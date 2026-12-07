/*
 * plaiground · Career Radar (API)
 * Parte de las empresas que te gustan, no de las ofertas: lee sus páginas de empleo públicas,
 * filtra los puestos que encajan con lo que buscas y la IA explica la afinidad con tu perfil.
 *
 *   POST /api/radar/profile  { pdf?: base64, text?: string, lang }        → perfil estructurado (no se guarda el CV)
 *   POST /api/radar/scan     { profile, prefs, companies: [{name,url}], lang } → empresas, ofertas, afinidad y enlaces
 *   POST /api/radar/similar  { profile, prefs, seeds, exclude, lang } → hasta 10 empresas parecidas con ofertas abiertas para ti
 *
 * Fuentes: solo las APIs públicas de empleo de Greenhouse, Lever, Ashby y Workable (las mismas que alimentan
 * la página de empleo de cada empresa). LinkedIn, InfoJobs e Indeed no se leen: se devuelven enlaces de búsqueda.
 * IA: la misma capa gratuita de Gemini que el AI Brand Barometer (GEMINI_API_KEY). Sin clave → modo demo con reglas.
 */

const MAX_COMPANIES = 12;
const PROBE_BUDGET = 40;          // peticiones máximas para descubrir páginas de empleo por escaneo (RADAR_PROBE_BUDGET)
const MAX_SCORED = 30;            // ofertas que se puntúan con IA por escaneo
const SCANS_PER_IP_DAY = 8, PROFILES_PER_IP_DAY = 10;
const SIMILAR_WANT = 10, SIMILAR_CANDIDATES = 24, SIMILAR_BUDGET = 38, SIMILAR_PER_IP_DAY = 6; // empresas parecidas: cuántas, candidatas de la IA y peticiones para comprobarlas (RADAR_SIMILAR_BUDGET)
const DAILY_CALLS_DEFAULT = 300;  // tope global compartido con el AI Brand Barometer (tabla aibb_usage)
const MODELS = ['gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];

const BASE_TERMS = ['marketing', 'growth', 'brand', 'marca', 'product marketing', 'pmm', 'content', 'contenido', 'demand', 'communication', 'comunicacion', 'cmo', 'go-to-market', 'gtm', 'seo', 'lifecycle', 'crm', 'user acquisition', 'paid media', 'community manager', 'campaign', 'partnerships'];

export function createRadar(h) {
  const { json, sha256 } = h;
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
  const arr = (a, n, len) => (Array.isArray(a) ? a : []).map(x => clip(x, len || 80)).filter(Boolean).slice(0, n);
  const strip = html => String(html || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#\d+;|&\w+;/g, ' ');
  const parseJson = t => { try { return JSON.parse(String(t).replace(/^```(json)?|```$/g, '').trim()); } catch (e) { const m = String(t).match(/\{[\s\S]*\}/); try { return m ? JSON.parse(m[0]) : null; } catch (e2) { return null; } } };

  async function ensure(env) {
    await env.DB.batch([
      env.DB.prepare('CREATE TABLE IF NOT EXISTS aibb_usage (ts INTEGER NOT NULL, user_id TEXT, engine TEXT, kind TEXT, ok INTEGER)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS radar_usage (ts INTEGER NOT NULL, ip TEXT, kind TEXT)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_radar_usage ON radar_usage(ip, ts)'),
      // Caché de qué ATS usa cada empresa (o que no se encontró), para no volver a probar en cada escaneo
      env.DB.prepare('CREATE TABLE IF NOT EXISTS radar_boards (name TEXT PRIMARY KEY, ats TEXT, slug TEXT, checked_at INTEGER NOT NULL)')
    ]);
  }
  async function limited(env, ip, kind, max) {
    const since = Date.now() - 864e5;
    const all = await env.DB.prepare('SELECT COUNT(*) AS n FROM aibb_usage WHERE ts > ?').bind(since).first();
    if (all.n >= (+env.AIBB_DAILY_CALLS || DAILY_CALLS_DEFAULT)) return 'global_limit';
    const mine = await env.DB.prepare('SELECT COUNT(*) AS n FROM radar_usage WHERE ip = ? AND kind = ? AND ts > ?').bind(ip, kind, since).first();
    return mine.n >= max ? 'user_limit' : '';
  }
  const logUse = (env, ip, kind, ok) => env.DB.batch([
    env.DB.prepare('INSERT INTO radar_usage (ts, ip, kind) VALUES (?,?,?)').bind(Date.now(), ip, kind),
    env.DB.prepare('INSERT INTO aibb_usage (ts, user_id, engine, kind, ok) VALUES (?,?,?,?,?)').bind(Date.now(), 'radar', 'gemini', 'radar_' + kind, ok ? 1 : 0)
  ]).catch(() => { });

  /* ---------- Gemini (admite PDF) ---------- */
  async function gemini(env, parts, maxTokens = 8192) {
    if (!env.GEMINI_API_KEY) return { error: 'engine_off' };
    const models = env.GEMINI_MODEL ? [env.GEMINI_MODEL] : MODELS;
    const deadline = Date.now() + 55e3;
    let last = 'engine_failed';
    for (const m of models) {
      const left = deadline - Date.now(); if (left < 4000) break;
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
          method: 'POST', signal: AbortSignal.timeout(Math.min(40e3, left)),
          headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
          body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { maxOutputTokens: maxTokens, responseMimeType: 'application/json' } })
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok) {
          const text = ((d.candidates || [])[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
          const out = parseJson(text); if (out) return { data: out };
          last = 'bad_output'; continue;
        }
        console.error('radar gemini', m, r.status, JSON.stringify(d).slice(0, 300));
        last = r.status === 429 ? 'rate_limited' : 'engine_failed';
      } catch (e) { console.error('radar gemini', m, String(e).slice(0, 120)); }
    }
    return { error: last };
  }

  /* ---------- 1. Perfil ---------- */
  function cleanProfile(p) {
    p = p || {};
    return {
      name: clip(p.name, 80), headline: clip(p.headline, 200), years: Math.max(0, Math.min(50, parseInt(p.years, 10) || 0)),
      roles: arr(p.roles, 8), skills: arr(p.skills, 20), sectors: arr(p.sectors, 8), languages: arr(p.languages, 6),
      highlights: arr(p.highlights, 6, 220), summary: clip(p.summary, 600)
    };
  }
  function demoProfile(text) {
    const t = norm(text);
    const pick = list => list.filter(k => t.includes(norm(k)));
    const years = Math.max(0, ...(String(text).match(/(\d{1,2})\+?\s*(años|years)/gi) || []).map(x => parseInt(x, 10)));
    return cleanProfile({
      headline: clip(String(text).split('\n').map(s => s.trim()).filter(Boolean).slice(0, 2).join(' · '), 200),
      years, roles: pick(['Marketing Manager', 'Digital Marketing Manager', 'Head of Marketing', 'Brand Manager', 'Growth', 'Product Marketing', 'Marketing Lead', 'Senior Manager']),
      skills: pick(['IA generativa', 'GEO', 'SEO', 'Analítica', 'Analytics', 'Branding', 'Estrategia de marca', 'Paid media', 'CRM', 'Contenido', 'Visualización de datos', 'Prompt engineering', 'Google Analytics', 'Looker', 'Excel', 'Python']),
      sectors: pick(['retail', 'consumo', 'tecnología', 'SaaS', 'franquicias', 'banca', 'energía', 'agencia', 'consultoría']),
      languages: pick(['Español', 'Inglés', 'English', 'Spanish', 'Portugués', 'Francés']),
      summary: clip(text, 400)
    });
  }
  async function profile(req, env, ip) {
    const body = await req.json().catch(() => ({}));
    const lang = body.lang === 'en' ? 'en' : 'es';
    const pdf = typeof body.pdf === 'string' ? body.pdf.replace(/^data:application\/pdf;base64,/, '') : '';
    const text = clip(body.text, 20000);
    if (!pdf && text.length < 80) return json({ error: 'empty' }, 400);
    if (pdf.length > 6e6) return json({ error: 'too_big' }, 413);
    if (!env.GEMINI_API_KEY) {
      if (!text) return json({ error: 'engine_off' }, 503);
      return json({ mode: 'demo', profile: demoProfile(text) });
    }
    const lim = await limited(env, ip, 'profile', PROFILES_PER_IP_DAY); if (lim) return json({ error: lim }, 429);
    const prompt = `Eres un headhunter sénior. Lee este ${pdf ? 'CV o perfil de LinkedIn exportado en PDF' : 'CV o perfil profesional'} y devuelve SOLO un JSON con esta forma:
{"name":"","headline":"titular profesional en una línea","years":0,"roles":["puestos que ha tenido o a los que puede optar, máx. 8"],"skills":["competencias concretas, máx. 20"],"sectors":["sectores, máx. 8"],"languages":["idiomas con nivel si aparece"],"highlights":["logros concretos con cifras si las hay, máx. 6"],"summary":"resumen de 2-3 frases de lo que aporta"}
Reglas: usa solo lo que dice el documento, no inventes. years = años totales de experiencia profesional. Escribe en ${lang === 'en' ? 'inglés' : 'español'}.`;
    const parts = pdf ? [{ inline_data: { mime_type: 'application/pdf', data: pdf } }, { text: prompt }] : [{ text: prompt + '\n\nDOCUMENTO:\n' + text }];
    const r = await gemini(env, parts, 2048);
    await logUse(env, ip, 'profile', !r.error);
    if (r.error) return text ? json({ mode: 'demo', profile: demoProfile(text), warn: r.error }) : json({ error: r.error }, 502);
    return json({ mode: 'live', profile: cleanProfile(r.data) });
  }

  /* ---------- 2. Páginas de empleo (ATS) ---------- */
  const ATS = {
    greenhouse: async slug => {
      const r = await fetch(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null; const d = await r.json().catch(() => null); if (!d || !Array.isArray(d.jobs)) return null;
      return { url: `https://job-boards.greenhouse.io/${slug}`, jobs: d.jobs.map(j => ({ title: j.title, location: j.location && j.location.name, url: j.absolute_url, date: j.updated_at })) };
    },
    lever: async (slug, eu) => {
      for (const host of eu ? ['api.eu.lever.co', 'api.lever.co'] : ['api.lever.co']) {
        const r = await fetch(`https://${host}/v0/postings/${slug}?mode=json`, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) continue; const d = await r.json().catch(() => null); if (!Array.isArray(d)) continue;
        return { url: `https://jobs.${host === 'api.lever.co' ? '' : 'eu.'}lever.co/${slug}`, jobs: d.map(j => ({ title: j.text, location: (j.categories && (j.categories.location || (j.categories.allLocations || []).join(', '))) || '', dept: j.categories && (j.categories.team || j.categories.department), remote: /remote/i.test(j.workplaceType || ''), url: j.hostedUrl, desc: j.descriptionPlain, date: j.createdAt })) };
      }
      return null;
    },
    ashby: async slug => {
      const r = await fetch(`https://api.ashbyhq.com/posting-api/job-board/${slug}`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null; const d = await r.json().catch(() => null); if (!d || !Array.isArray(d.jobs)) return null;
      return { url: `https://jobs.ashbyhq.com/${slug}`, jobs: d.jobs.filter(j => j.isListed !== false).map(j => ({ title: j.title, location: j.location, dept: j.department || j.team, remote: !!j.isRemote, url: j.jobUrl, desc: j.descriptionPlain, date: j.publishedAt })) };
    },
    workable: async slug => {
      const r = await fetch(`https://apply.workable.com/api/v1/widget/accounts/${slug}`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null; const d = await r.json().catch(() => null); if (!d || !Array.isArray(d.jobs)) return null;
      return { url: `https://apply.workable.com/${slug}/`, jobs: d.jobs.map(j => ({ title: j.title, location: [j.city, j.country].filter(Boolean).join(', '), dept: j.department, remote: !!j.telecommuting, url: j.url || j.shortlink, date: j.published_on })) };
    }
  };
  // Si el usuario pega la URL de la página de empleo, sabemos el ATS sin probar
  function fromUrl(u) {
    const s = String(u || '').trim(); if (!s) return null;
    const pats = [
      [/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([\w-]+)/i, 'greenhouse'],
      [/boards-api\.greenhouse\.io\/v1\/boards\/([\w-]+)/i, 'greenhouse'],
      [/jobs\.eu\.lever\.co\/([\w.-]+)/i, 'lever-eu'],
      [/jobs\.lever\.co\/([\w.-]+)/i, 'lever'],
      [/jobs\.ashbyhq\.com\/([\w.%-]+)/i, 'ashby'],
      [/apply\.workable\.com\/([\w-]+)/i, 'workable'],
      [/([\w-]+)\.workable\.com/i, 'workable']
    ];
    for (const [re, ats] of pats) { const m = s.match(re); if (m && m[1] && !/^(api|www|apply)$/i.test(m[1])) return ats === 'lever-eu' ? { ats: 'lever', slug: m[1], eu: true } : { ats, slug: m[1] }; }
    return null;
  }
  const slugsFor = name => {
    const n = norm(name).replace(/&/g, 'and').replace(/[^a-z0-9 .-]/g, '').trim();
    const base = n.replace(/\s+(ai|inc|sl|s\.l\.|sa|s\.a\.|ltd|gmbh|group|grupo)$/g, '');
    return [...new Set([n.replace(/[\s.]+/g, ''), n.replace(/[\s.]+/g, '-'), base.replace(/[\s.]+/g, '')].filter(x => x.length > 1))];
  };
  // pass 0: primera variante del nombre; pass 1: segunda variante, solo para las que no aparecieron
  async function resolve(env, c, budget, pass = 0) {
    const key = norm(c.name);
    const direct = fromUrl(c.url);
    if (direct) { if (pass) return { ats: '', miss: 'url' }; const b = await ATS[direct.ats](direct.slug, direct.eu).catch(() => null); budget.n -= 1; if (b) return Object.assign({ ats: direct.ats, slug: direct.slug }, b); return { ats: '', miss: 'url' }; }
    const cached = await env.DB.prepare('SELECT ats, slug, checked_at FROM radar_boards WHERE name = ?').bind(key).first().catch(() => null);
    if (!pass && cached && cached.ats) { const b = await ATS[cached.ats](cached.slug).catch(() => null); budget.n -= 1; if (b) return Object.assign({ ats: cached.ats, slug: cached.slug }, b); }
    if (cached && !cached.ats && Date.now() - cached.checked_at < 7 * 864e5) return { ats: '', miss: 'none' };
    const slugs = slugsFor(c.name).slice(pass, pass + 1);
    if (!slugs.length) return { ats: '', miss: 'none', done: true };
    for (const slug of slugs) {
      for (const ats of ['ashby', 'greenhouse', 'lever', 'workable']) {
        if (budget.n <= 0) return { ats: '', miss: 'budget' };
        budget.n -= 1;
        const b = await ATS[ats](slug).catch(() => null);
        if (b && b.jobs) {
          await env.DB.prepare('INSERT INTO radar_boards (name, ats, slug, checked_at) VALUES (?,?,?,?) ON CONFLICT(name) DO UPDATE SET ats = excluded.ats, slug = excluded.slug, checked_at = excluded.checked_at').bind(key, ats, slug, Date.now()).run().catch(() => { });
          return Object.assign({ ats, slug }, b);
        }
      }
    }
    const done = pass === 1 || slugsFor(c.name).length < 2;
    if (done) await env.DB.prepare('INSERT INTO radar_boards (name, ats, slug, checked_at) VALUES (?,?,?,?) ON CONFLICT(name) DO UPDATE SET ats = excluded.ats, slug = excluded.slug, checked_at = excluded.checked_at').bind(key, '', '', Date.now()).run().catch(() => { });
    return { ats: '', miss: 'none', done };
  }

  /* ---------- 3. Filtro, afinidad y enlaces ---------- */
  function roleTerms(prefs) {
    const extra = [].concat(prefs.roles || []).map(norm).flatMap(r => [r].concat(r.split(/[\s,/|·-]+/).filter(w => w.length > 3 && !/^(manager|senior|lead|head|director|responsable|jefe|junior|especialista|specialist)$/.test(w))));
    return [...new Set(BASE_TERMS.concat(extra).filter(Boolean))];
  }
  function locOk(job, prefs) {
    const locs = (prefs.locations || []).map(norm).filter(Boolean);
    if (!locs.length) return true;
    const l = norm(job.location);
    if (!l) return true;
    const remoteWanted = locs.some(x => /remot|remote/.test(x));
    if (remoteWanted && (job.remote || /remote|remoto|anywhere|europe|emea|\beu\b/.test(l))) return true;
    const toks = locs.flatMap(x => x.split(/[\s,/]+/)).filter(w => w.length > 3 && !/remot|remote|hibrido|hybrid|presencial|internacional|international/.test(w));
    if (toks.some(t => l.includes(t))) return true;
    if (toks.some(t => /espana|spain|madrid|barcelona|valencia/.test(t)) && /spain|espana|madrid|barcelona|valencia|malaga|sevilla|bilbao/.test(l)) return true;
    return false;
  }
  const li = q => 'https://www.linkedin.com/search/results/people/?keywords=' + encodeURIComponent(q);
  function companyLinks(name, prefs) {
    const role = (prefs.roles || [])[0] || 'marketing';
    const where = (prefs.locations || []).find(x => !/remot/i.test(x)) || 'España';
    return {
      linkedinJobs: 'https://www.linkedin.com/jobs/search/?keywords=' + encodeURIComponent(name + ' ' + role) + '&location=' + encodeURIComponent(where),
      infojobs: 'https://www.infojobs.net/jobsearch/search-results/list.xhtml?keyword=' + encodeURIComponent(name + ' ' + role),
      google: 'https://www.google.com/search?q=' + encodeURIComponent(`"${name}" careers OR empleo ${role}`),
      people: [
        { label: 'Marketing', url: li(`${name} marketing`) },
        { label: 'Talent / RR. HH.', url: li(`${name} talent acquisition recruiter`) },
        { label: 'CEO / founders', url: li(`${name} CEO founder`) }
      ]
    };
  }
  function heuristic(job, p, terms) {
    const t = norm(job.title + ' ' + (job.dept || '') + ' ' + (job.desc || '').slice(0, 800));
    const mine = [].concat(p.roles || [], p.skills || [], p.sectors || []).map(norm).filter(w => w.length > 2);
    const hits = mine.filter(w => t.includes(w));
    const roleHit = terms.filter(w => norm(job.title).includes(w)).length;
    const senior = /senior|head|lead|manager|director|responsable/.test(norm(job.title)) && (p.years || 0) >= 8 ? 10 : 0;
    const affinity = Math.max(25, Math.min(88, 38 + roleHit * 10 + hits.length * 6 + senior));
    return { affinity, why: hits.length ? ['Coincide con: ' + hits.slice(0, 4).join(', ')] : ['Puesto del área que buscas'], gap: '', pitch: '', contacts: ['Head of Marketing', 'Talent Acquisition'] };
  }

  // Empresa + su página de empleo → ofertas de tu área y tu zona
  function entry(name, b, prefs, terms) {
    const all = b.jobs || [];
    const roleJobs = all.filter(j => { const t = norm(j.title + ' ' + (j.dept || '')); return terms.some(w => t.includes(w)); });
    const matches = roleJobs.filter(j => locOk(j, prefs)).slice(0, 8).map(j => ({ title: clip(j.title, 140), location: clip(j.location, 120), dept: clip(j.dept, 60), remote: !!j.remote, url: clip(j.url, 400), desc: clip(strip(j.desc), 700), date: j.date || null }));
    return { name, ats: b.ats || '', board: b.url || '', miss: b.miss || '', total: all.length, roleTotal: roleJobs.length, matches, links: companyLinks(name, prefs) };
  }

  // Afinidad de cada oferta con el perfil (IA o reglas) y búsquedas de contactos
  async function score(env, ip, kind, lang, p, prefs, terms, out) {
    const flat = [];
    out.forEach((c, ci) => c.matches.forEach((m, mi) => { if (flat.length < MAX_SCORED) flat.push({ id: `${ci}.${mi}`, company: c.name, ...m }); }));
    // ai: 'ok' (la IA ha puntuado o no había nada que puntuar), 'off' (sin clave) o el error de la llamada
    let mode = env.GEMINI_API_KEY && !flat.length ? 'live' : 'demo', tips = [], ai = env.GEMINI_API_KEY ? 'ok' : 'off';
    if (flat.length && env.GEMINI_API_KEY) {
      const prompt = `Eres un headhunter sénior que ayuda a esta persona a decidir a qué ofertas postularse. Escribe en ${lang === 'en' ? 'inglés' : 'español'}, en tono directo.
PERFIL: ${JSON.stringify(p)}
LO QUE BUSCA: ${JSON.stringify(prefs)}
OFERTAS: ${JSON.stringify(flat.map(f => ({ id: f.id, company: f.company, title: f.title, location: f.location, dept: f.dept, desc: f.desc.slice(0, 450) })))}
Devuelve SOLO un JSON: {"items":[{"id":"","affinity":0,"why":["máx. 2 motivos concretos, citando el perfil"],"gap":"lo que le falta o el riesgo principal, en una frase","pitch":"una frase para abrir el mensaje a la empresa, en primera persona, sin clichés","contacts":["2 cargos concretos a quien escribir en esa empresa para este puesto"]}],"tips":["máx. 3 consejos para la búsqueda en conjunto"]}
affinity de 0 a 100: 85+ encaje excelente, 70-84 bueno, 50-69 posible con esfuerzo, <50 flojo. Sé exigente con la seniority y el idioma. No inventes datos del perfil.`;
      const r = await gemini(env, [{ text: prompt }]);
      await logUse(env, ip, kind, !r.error);
      if (r.error || !r.data || !Array.isArray(r.data.items)) ai = r.error || 'bad_output';
      if (!r.error && r.data && Array.isArray(r.data.items)) {
        mode = 'live';
        const by = {}; r.data.items.forEach(x => { if (x && x.id) by[String(x.id)] = x; });
        out.forEach((c, ci) => c.matches.forEach((m, mi) => {
          const x = by[`${ci}.${mi}`];
          const s = x ? { affinity: Math.max(0, Math.min(100, parseInt(x.affinity, 10) || 0)), why: arr(x.why, 2, 220), gap: clip(x.gap, 220), pitch: clip(x.pitch, 300), contacts: arr(x.contacts, 2, 60) } : heuristic(m, p, terms);
          Object.assign(m, s);
        }));
        tips = arr(r.data.tips, 3, 240);
      }
    } else if (flat.length) await logUse(env, ip, kind, 1);
    out.forEach(c => c.matches.forEach(m => {
      if (m.affinity == null) Object.assign(m, heuristic(m, p, terms));
      m.people = (m.contacts && m.contacts.length ? m.contacts : ['Head of Marketing', 'Talent Acquisition']).map(r => ({ label: r, url: li(`${r} ${c.name}`) }));
      delete m.desc;
    }));
    out.forEach(c => c.matches.sort((a, b) => b.affinity - a.affinity));
    return { mode, tips, ai };
  }

  async function scan(req, env, ip) {
    const body = await req.json().catch(() => ({}));
    const lang = body.lang === 'en' ? 'en' : 'es';
    const p = cleanProfile(body.profile);
    const prefs = { roles: arr(body.prefs && body.prefs.roles, 8), keywords: arr(body.prefs && body.prefs.keywords, 10), locations: arr(body.prefs && body.prefs.locations, 6) };
    const companies = (Array.isArray(body.companies) ? body.companies : []).map(c => ({ name: clip(c && c.name, 60), url: clip(c && c.url, 300) })).filter(c => c.name).slice(0, MAX_COMPANIES);
    if (!companies.length) return json({ error: 'no_companies' }, 400);
    const lim = await limited(env, ip, 'scan', SCANS_PER_IP_DAY); if (lim) return json({ error: lim }, 429);

    const budget = { n: +env.RADAR_PROBE_BUDGET || PROBE_BUDGET }, terms = roleTerms(prefs);
    const out = [];
    // De 3 en 3, para no superar el límite de peticiones simultáneas. Segunda pasada con otra variante del nombre si queda presupuesto.
    const found = new Array(companies.length);
    for (let i = 0; i < companies.length; i += 3) {
      const batch = await Promise.all(companies.slice(i, i + 3).map(c => resolve(env, c, budget).catch(() => ({ ats: '', miss: 'error' }))));
      batch.forEach((b, k) => { found[i + k] = b; });
    }
    for (let i = 0; i < companies.length && budget.n > 0; i++) {
      const b = found[i];
      if (b.miss === 'none' && b.done === false) { const r2 = await resolve(env, companies[i], budget, 1).catch(() => b); if (r2.miss !== 'budget') found[i] = r2; }
    }
    {
      found.forEach((b, i) => out.push(entry(companies[i].name, b, prefs, terms)));
    }

    const { mode, tips, ai } = await score(env, ip, 'scan', lang, p, prefs, terms, out);
    out.forEach(c => c.matches.sort((a, b) => b.affinity - a.affinity));
    return json({ mode, ai, companies: out, tips, scannedAt: Date.now() });
  }


  /* ---------- 4. Empresas parecidas que SÍ tienen ofertas para ti ---------- */
  // La IA propone candidatas (con su ATS y su identificador si los conoce) y solo se devuelven las que,
  // comprobado en su página de empleo, tienen hoy puestos de tu área y tu zona.
  async function probe(env, cand, budget) {
    const key = norm(cand.name);
    const cached = await env.DB.prepare('SELECT ats, slug, checked_at FROM radar_boards WHERE name = ?').bind(key).first().catch(() => null);
    if (cached && !cached.ats && Date.now() - cached.checked_at < 7 * 864e5) return null;
    const tries = [];
    if (cached && cached.ats) tries.push([cached.ats, cached.slug]);
    const slug = String(cand.slug || '').toLowerCase().replace(/[^a-z0-9.-]/g, '');
    if (ATS[cand.ats] && slug) tries.push([cand.ats, slug]);
    const s0 = slug || slugsFor(cand.name)[0];
    if (s0) ['ashby', 'greenhouse', 'lever', 'workable'].forEach(a => tries.push([a, s0]));
    const seen = new Set();
    for (const [ats, sl] of tries) {
      const k = ats + ':' + sl; if (seen.has(k)) continue; seen.add(k);
      if (budget.n <= 0) return null;
      budget.n -= 1;
      const b = await ATS[ats](sl).catch(() => null);
      if (b && b.jobs) {
        await env.DB.prepare('INSERT INTO radar_boards (name, ats, slug, checked_at) VALUES (?,?,?,?) ON CONFLICT(name) DO UPDATE SET ats = excluded.ats, slug = excluded.slug, checked_at = excluded.checked_at').bind(key, ats, sl, Date.now()).run().catch(() => { });
        return Object.assign({ ats, slug: sl }, b);
      }
    }
    return null;
  }
  async function similar(req, env, ip) {
    const body = await req.json().catch(() => ({}));
    const lang = body.lang === 'en' ? 'en' : 'es';
    const p = cleanProfile(body.profile);
    const prefs = { roles: arr(body.prefs && body.prefs.roles, 8), keywords: arr(body.prefs && body.prefs.keywords, 10), locations: arr(body.prefs && body.prefs.locations, 6) };
    const seeds = arr(body.seeds, 12, 60);
    const exclude = new Set(arr(body.exclude, 60, 60).concat(seeds).map(norm));
    const want = Math.max(1, Math.min(SIMILAR_WANT, parseInt(body.count, 10) || SIMILAR_WANT));
    if (!seeds.length) return json({ error: 'no_companies' }, 400);
    if (!env.GEMINI_API_KEY) return json({ error: 'engine_off' }, 503);
    const lim = await limited(env, ip, 'similar', SIMILAR_PER_IP_DAY); if (lim) return json({ error: lim }, 429);

    const prompt = `Eres un headhunter sénior. Esta persona busca trabajo y le gustan estas empresas: ${JSON.stringify(seeds)}.
PERFIL: ${JSON.stringify({ headline: p.headline, years: p.years, roles: p.roles, skills: p.skills.slice(0, 12), sectors: p.sectors })}
LO QUE BUSCA: ${JSON.stringify(prefs)}
Propón ${SIMILAR_CANDIDATES} empresas PARECIDAS (mismo tipo de producto, mercado, etapa o cultura) que probablemente estén contratando perfiles como el suyo en sus ubicaciones (o en remoto si lo acepta). No repitas estas: ${JSON.stringify([...exclude].slice(0, 40))}.
Prioriza startups y scale-ups que publican sus ofertas en Ashby, Greenhouse, Lever o Workable. Para cada una indica el ATS y el identificador de su página de empleo solo si los conoces (p. ej. jobs.ashbyhq.com/<slug>, boards.greenhouse.io/<slug>, jobs.lever.co/<slug>, apply.workable.com/<slug>); si no, deja "".
Devuelve SOLO un JSON: {"companies":[{"name":"","why":"en qué se parece a las que le gustan y por qué encaja con su perfil, una frase en ${lang === 'en' ? 'inglés' : 'español'}","similarTo":"cuál de sus empresas","ats":"ashby|greenhouse|lever|workable|","slug":""}]}`;
    const r = await gemini(env, [{ text: prompt }], 4096);
    await logUse(env, ip, 'similar', !r.error);
    if (r.error || !r.data || !Array.isArray(r.data.companies)) return json({ error: r.error === 'rate_limited' ? 'rate_limited' : 'ai_failed' }, 502);
    const cands = [], seen = new Set();
    r.data.companies.forEach(c => {
      const name = clip(c && c.name, 60), k = norm(name);
      if (!name || exclude.has(k) || seen.has(k)) return; seen.add(k);
      cands.push({ name, why: clip(c.why, 260), similarTo: clip(c.similarTo, 60), ats: String(c.ats || '').toLowerCase(), slug: clip(c.slug, 60) });
    });

    const budget = { n: +env.RADAR_SIMILAR_BUDGET || SIMILAR_BUDGET }, terms = roleTerms(prefs);
    const out = [], tried = []; let checked = 0, withBoard = 0;
    // De 4 en 4 hasta tener las que se piden con ofertas para ti, o agotar candidatas o presupuesto
    for (let i = 0; i < cands.length && out.length < want && budget.n > 0; i += 4) {
      const group = cands.slice(i, i + 4);
      const boards = await Promise.all(group.map(c => probe(env, c, budget).catch(() => null)));
      boards.forEach((b, k) => {
        checked++; tried.push(group[k].name);
        if (!b) return; withBoard++;
        const e = entry(group[k].name, b, prefs, terms);
        if (e.matches.length && out.length < want) out.push(Object.assign(e, { why: group[k].why, similarTo: group[k].similarTo }));
      });
    }
    const { mode } = out.length ? await score(env, ip, 'similar_score', lang, p, prefs, terms, out) : { mode: 'live' };
    out.sort((a, b) => (b.matches[0] ? b.matches[0].affinity : 0) - (a.matches[0] ? a.matches[0].affinity : 0));
    return json({ mode, companies: out, tried, checked, withBoard, candidates: cands.length, scannedAt: Date.now() });
  }

  return async function radar(req, env, url, pathname, m) {
    if (!env.DB) return json({ error: 'no_db' }, 503);
    await ensure(env);
    const ip = (await sha256((req.headers.get('cf-connecting-ip') || 'local') + ':radar')).slice(0, 32);
    if (pathname === '/api/radar/profile' && m === 'POST') return profile(req, env, ip);
    if (pathname === '/api/radar/scan' && m === 'POST') return scan(req, env, ip);
    if (pathname === '/api/radar/similar' && m === 'POST') return similar(req, env, ip);
    return json({ error: 'not_found' }, 404);
  };
}
