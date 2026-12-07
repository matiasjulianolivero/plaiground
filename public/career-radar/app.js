/* plaiground · Career Radar (cliente)
   Todo el estado (perfil, preferencias, empresas y último escaneo) vive en localStorage: no hay cuentas. */
(function () {
  'use strict';
  var H = document.documentElement, KEY = 'plg-radar';
  var $ = function (id) { return document.getElementById(id); };
  var L = function () { return H.getAttribute('data-lang') === 'en' ? 'en' : 'es'; };
  var T = function (es, en) { return L() === 'en' ? en : es; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var load = function () { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
  var S = load();
  var save = function () { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { } };
  var toast = function (msg) { var t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(function () { t.classList.remove('on'); }, 2200); };
  var track = function (n) { try { if (window.plgTrack) window.plgTrack(n); } catch (e) { } };
  var LI = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM3 9h4v12H3zM9 9h3.8v1.7h.1c.5-1 1.8-2 3.8-2 4 0 4.8 2.6 4.8 6V21h-4v-5.4c0-1.3 0-3-1.8-3s-2.1 1.4-2.1 2.9V21H9z"/></svg>';
  var EXAMPLE = 'Tacmind\nPeec AI\nProfound\nn8n\nAppFollow | https://jobs.lever.co/appfollow\ndeepset\nMaisa\nNeuralTrust\nAtomic One\nFilestage\nInspekt AI\nCabify';

  /* ---------- formulario ---------- */
  function restore() {
    $('cvText').value = S.cvText || '';
    $('roles').value = (S.prefs && S.prefs.roles || []).join(', ');
    $('kw').value = (S.prefs && S.prefs.keywords || []).join(', ');
    if (S.prefs && S.prefs.locations) document.querySelectorAll('#locs input').forEach(function (i) { i.checked = S.prefs.locations.indexOf(i.value) >= 0; });
    $('cos').value = S.companiesText || '';
    renderProfile();
    if (S.last) renderResults(S.last);
  }
  var list = function (v) { return String(v || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean); };
  function readPrefs() {
    S.prefs = { roles: list($('roles').value), keywords: list($('kw').value), locations: [].slice.call(document.querySelectorAll('#locs input:checked')).map(function (i) { return i.value; }) };
    S.companiesText = $('cos').value; S.cvText = $('cvText').value; save();
    return S.prefs;
  }
  function readCompanies() {
    return $('cos').value.split('\n').map(function (l) {
      var p = l.split('|'); var name = (p[0] || '').trim(), url = (p[1] || '').trim();
      if (!url && /^https?:\/\//i.test(name)) { url = name; name = name.replace(/^https?:\/\/(www\.)?/i, '').split(/[./]/)[0]; }
      return { name: name, url: url };
    }).filter(function (c) { return c.name; }).slice(0, 12);
  }
  ['roles', 'kw', 'cos', 'cvText'].forEach(function (id) { $(id).addEventListener('change', readPrefs); });
  $('locs').addEventListener('change', readPrefs);
  $('exBtn').onclick = function () { $('cos').value = EXAMPLE; if (!$('roles').value) $('roles').value = 'Marketing Manager, Marketing Lead, Product Marketing Manager, Head of Marketing'; if (!$('kw').value) $('kw').value = 'IA, GEO, marca, growth, datos'; readPrefs(); };

  /* ---------- perfil ---------- */
  var pdfData = '';
  function setFile(f) {
    if (!f) return;
    if (!/pdf$/i.test(f.type) && !/\.pdf$/i.test(f.name)) { $('pfErr').textContent = T('Tiene que ser un PDF.', 'It must be a PDF.'); return; }
    if (f.size > 4 * 1024 * 1024) { $('pfErr').textContent = T('El PDF pesa más de 4 MB.', 'The PDF is over 4 MB.'); return; }
    var r = new FileReader();
    r.onload = function () { pdfData = String(r.result).split(',')[1] || ''; $('pfErr').textContent = ''; $('drop').querySelector('b').textContent = '📄 ' + f.name; readProfile(); };
    r.readAsDataURL(f);
  }
  $('file').onchange = function (e) { setFile(e.target.files[0]); };
  var drop = $('drop');
  ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (e) { setFile(e.dataTransfer.files[0]); });
  $('pfBtn').onclick = readProfile;

  function readProfile() {
    readPrefs();
    // Sin datos de contacto: se quitan emails, teléfonos y URLs antes de enviar el texto a la IA
    var text = $('cvText').value.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]').replace(/\+\d[\d\s]{8,}\d|\b[6-9]\d{2}[\s.]?\d{3}[\s.]?\d{3}\b/g, '[tel]').replace(/https?:\/\/\S+|linkedin\.com\/\S+/gi, '[url]').trim();
    if (!pdfData && text.length < 80) { $('pfErr').textContent = T('Sube un PDF o pega al menos unas líneas de tu CV.', 'Upload a PDF or paste a few lines of your CV.'); return; }
    $('pfErr').textContent = ''; $('pfBtn').disabled = true; $('pfState').textContent = T('Leyendo tu perfil…', 'Reading your profile…');
    fetch('/api/radar/profile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pdf: pdfData || undefined, text: text || undefined, lang: L() }) })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (x) {
        if (!x.ok || !x.d.profile) throw new Error(x.d.error || 'error');
        S.profile = x.d.profile; S.profileMode = x.d.mode; save(); renderProfile(); track('radar_profile');
        $('pfState').textContent = x.d.mode === 'live' ? T('Perfil listo ✓', 'Profile ready ✓') : T('Perfil en modo demo (sin IA)', 'Demo profile (no AI)');
      })
      .catch(function (e) { $('pfState').textContent = ''; $('pfErr').textContent = errMsg(e.message); })
      .then(function () { $('pfBtn').disabled = false; });
  }
  function chips(key, items) {
    return '<div class="chips">' + items.map(function (s, i) { return '<span class="chip">' + esc(s) + '<button type="button" data-k="' + key + '" data-i="' + i + '" aria-label="' + T('Quitar', 'Remove') + '">×</button></span>'; }).join('') + '</div>';
  }
  function renderProfile() {
    var p = S.profile, el = $('pfOut');
    if (!p) { el.innerHTML = ''; return; }
    el.innerHTML = '<div class="pf"><h4>' + esc(p.name || T('Tu perfil', 'Your profile')) + '</h4><div class="small">' + esc(p.headline || '') + (p.years ? ' · ' + p.years + T(' años de experiencia', ' years of experience') : '') + '</div>' +
      (p.roles && p.roles.length ? '<div class="k">' + T('Puestos', 'Roles') + '</div>' + chips('roles', p.roles) : '') +
      (p.skills && p.skills.length ? '<div class="k">' + T('Competencias', 'Skills') + '</div>' + chips('skills', p.skills) : '') +
      (p.highlights && p.highlights.length ? '<div class="k">' + T('Logros', 'Achievements') + '</div><ul class="hl">' + p.highlights.map(function (h) { return '<li>' + esc(h) + '</li>'; }).join('') + '</ul>' : '') +
      '<p class="small" style="margin:12px 0 0"><button class="linkbtn" id="pfClear" type="button">' + T('Borrar mi perfil de este navegador', 'Delete my profile from this browser') + '</button></p></div>';
    el.querySelectorAll('.chip button').forEach(function (b) { b.onclick = function () { S.profile[b.dataset.k].splice(+b.dataset.i, 1); save(); renderProfile(); }; });
    $('pfClear').onclick = function () { delete S.profile; delete S.cvText; $('cvText').value = ''; pdfData = ''; save(); renderProfile(); $('pfState').textContent = ''; };
    if (!(S.prefs && S.prefs.roles && S.prefs.roles.length) && !$('roles').value && p.roles && p.roles.length) $('roles').value = p.roles.slice(0, 4).join(', ');
  }

  /* ---------- escaneo ---------- */
  function errMsg(code) {
    return ({
      user_limit: T('Has llegado al límite de hoy en la beta. Vuelve mañana.', 'You’ve reached today’s beta limit. Come back tomorrow.'),
      global_limit: T('La beta ha llegado a su límite de hoy. Vuelve mañana.', 'The beta has hit today’s limit. Come back tomorrow.'),
      engine_off: T('La IA no está disponible ahora mismo: pega el texto de tu CV y lo leemos sin IA.', 'AI isn’t available right now: paste your CV text and we’ll read it without AI.'),
      too_big: T('El PDF es demasiado grande.', 'The PDF is too large.'),
      no_companies: T('Añade al menos una empresa.', 'Add at least one company.'),
      empty: T('Falta tu CV.', 'Your CV is missing.')
    })[code] || T('Algo ha fallado. Inténtalo de nuevo en un momento.', 'Something went wrong. Try again in a moment.');
  }
  $('scanBtn').onclick = function () {
    var prefs = readPrefs(), cos = readCompanies();
    if (!cos.length) { $('scanErr').textContent = errMsg('no_companies'); $('cos').focus(); return; }
    $('scanErr').textContent = ''; $('scanBtn').disabled = true; $('results').innerHTML = '';
    var run = $('run');
    run.innerHTML = '<div class="card" style="margin-top:26px"><h3>' + T('Barriendo tus empresas…', 'Sweeping your companies…') + '</h3><div class="bar"><i id="pbar"></i></div><div class="tasks">' +
      [T('Buscando sus páginas de empleo', 'Finding their careers pages'), T('Leyendo las ofertas abiertas', 'Reading open roles'), T('Filtrando por tu área y tu zona', 'Filtering by your field and location'), T('Calculando tu afinidad con cada puesto', 'Scoring your fit for each role')]
        .map(function (t, i) { return '<div class="task' + (i ? '' : ' on') + '" data-i="' + i + '"><span class="st"></span>' + t + '</div>'; }).join('') + '</div><p class="small" style="margin:12px 0 0">' + T('Tarda entre 20 y 60 segundos.', 'Takes 20 to 60 seconds.') + '</p></div>';
    run.scrollIntoView({ behavior: 'smooth', block: 'start' });
    var step = 0, tick = setInterval(function () {
      if (step >= 3) return; var ts = run.querySelectorAll('.task');
      ts[step].className = 'task ok'; ts[step].querySelector('.st').textContent = '✓'; step++; ts[step].className = 'task on';
      $('pbar').style.width = (step * 24) + '%';
    }, 6000);
    setTimeout(function () { var b = $('pbar'); if (b) b.style.width = '8%'; }, 50);
    fetch('/api/radar/scan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profile: S.profile || {}, prefs: prefs, companies: cos, lang: L() }) })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (x) {
        if (!x.ok) throw new Error(x.d.error || 'error');
        S.last = x.d; save(); track('radar_scan');
        run.innerHTML = ''; renderResults(x.d);
        $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
      .catch(function (e) { run.innerHTML = ''; $('scanErr').textContent = errMsg(e.message); })
      .then(function () { clearInterval(tick); $('scanBtn').disabled = false; });
  };

  /* ---------- resultados ---------- */
  var filter = 'all';
  var ACOL = function (a) { return a >= 85 ? '#0F9D6B' : a >= 70 ? '#19B5A5' : a >= 50 ? '#E0A100' : '#D9480F'; };
  var ATS_NAME = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workable: 'Workable' };
  function flat(d) { var out = []; d.companies.forEach(function (c) { c.matches.forEach(function (m) { out.push(Object.assign({ company: c.name }, m)); }); }); return out.sort(function (a, b) { return b.affinity - a.affinity; }); }
  function renderResults(d) {
    var jobs = flat(d), found = d.companies.filter(function (c) { return c.ats; }).length, best = jobs[0];
    var when = new Date(d.scannedAt || Date.now()).toLocaleString(L() === 'en' ? 'en-GB' : 'es-ES', { dateStyle: 'medium', timeStyle: 'short' });
    var shown = jobs.filter(function (j) { return filter === 'all' || (filter === 'top' ? j.affinity >= 70 : j.remote || /remot|remote/i.test(j.location)); });
    var html = '<div class="rhead"><div><div class="eyebrow">' + T('Tu radar', 'Your radar') + '</div><h2>' + (jobs.length ? jobs.length + T(' puestos para ti', ' roles for you') : T('Ningún puesto de tu área ahora mismo', 'No roles in your field right now')) + '</h2><div class="meta">' + when + ' · ' + d.companies.length + T(' empresas', ' companies') + '</div></div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><span class="tag ' + (d.mode === 'live' ? 'live' : 'demo') + '">' + (d.mode === 'live' ? T('Afinidad con IA', 'AI fit') : T('Afinidad sin IA (demo)', 'Fit without AI (demo)')) + '</span><button class="btn sm ghost" id="csvBtn" type="button">' + T('Exportar CSV', 'Export CSV') + '</button></div></div>';
    html += '<div class="kpis"><div class="kpi top"><div class="l">' + T('Mejor encaje', 'Best fit') + '</div><div class="v">' + (best ? best.affinity + '%' : '–') + '</div><div class="d">' + (best ? esc(best.title) + ' · ' + esc(best.company) : T('Prueba con más empresas o puestos', 'Try more companies or roles')) + '</div></div>' +
      '<div class="kpi"><div class="l">' + T('Empresas', 'Companies') + '</div><div class="v">' + d.companies.length + '</div><div class="d">' + found + T(' con página de empleo leída', ' with a careers page read') + '</div></div>' +
      '<div class="kpi"><div class="l">' + T('Puestos que encajan', 'Matching roles') + '</div><div class="v">' + jobs.length + '</div><div class="d">' + jobs.filter(function (j) { return j.affinity >= 70; }).length + T(' con afinidad alta (70+)', ' with high fit (70+)') + '</div></div>' +
      '<div class="kpi"><div class="l">' + T('Ofertas leídas', 'Roles read') + '</div><div class="v">' + d.companies.reduce(function (a, c) { return a + (c.total || 0); }, 0) + '</div><div class="d">' + T('en todas sus áreas', 'across all teams') + '</div></div></div>';
    if (d.tips && d.tips.length) html += '<ul class="tips">' + d.tips.map(function (t) { return '<li><span>💡</span><span>' + esc(t) + '</span></li>'; }).join('') + '</ul>';
    if (jobs.length) {
      html += '<div class="filt" role="group">' + [['all', T('Todos', 'All')], ['top', T('Afinidad 70+', 'Fit 70+')], ['remote', T('Remoto', 'Remote')]].map(function (f) { return '<button type="button" data-f="' + f[0] + '" aria-pressed="' + (filter === f[0]) + '">' + f[1] + '</button>'; }).join('') + '</div>';
      html += '<div class="jobs">' + (shown.length ? shown.map(jobCard).join('') : '<div class="empty">' + T('Ningún puesto con este filtro.', 'No roles with this filter.') + '</div>') + '</div>';
    }
    html += '<div class="rhead" style="margin-top:44px"><div><div class="eyebrow">' + T('Empresa a empresa', 'Company by company') + '</div><h2 style="font-size:clamp(26px,3.2vw,38px)">' + T('Dónde mirar y a quién escribir', 'Where to look and who to write to') + '</h2></div></div><div class="cos">' + d.companies.map(coRow).join('') + '</div>';
    $('results').innerHTML = html;
    $('results').querySelectorAll('.filt button').forEach(function (b) { b.onclick = function () { filter = b.dataset.f; renderResults(d); }; });
    $('results').querySelectorAll('[data-copy]').forEach(function (b) { b.onclick = function () { var t = b.getAttribute('data-copy'); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast(T('Frase copiada', 'Line copied')); }, function () { toast(t); }); }; });
    $('csvBtn').onclick = function () { csv(d); };
  }
  function people(list) { return (list || []).map(function (p) { return '<a class="li" href="' + esc(p.url) + '" target="_blank" rel="noopener">' + LI + esc(p.label) + '</a>'; }).join(''); }
  function jobCard(j) {
    var a = Math.round(j.affinity || 0);
    return '<article class="job"><div class="aff" style="--a:' + a + ';--ac:' + ACOL(a) + '"><b>' + a + '<small>' + T('afinidad', 'fit') + '</small></b></div><div>' +
      '<h3>' + esc(j.title) + '</h3><div class="co"><b>' + esc(j.company) + '</b>' + (j.location ? ' · ' + esc(j.location) : '') + (j.remote ? ' · ' + T('remoto', 'remote') : '') + '</div>' +
      (j.why && j.why.length ? '<ul>' + j.why.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul>' : '') +
      (j.gap ? '<div class="gap"><b>' + T('Ojo:', 'Watch out:') + '</b> ' + esc(j.gap) + '</div>' : '') +
      (j.pitch ? '<div class="pitch"><span>“' + esc(j.pitch) + '”</span><button class="btn sm ghost" type="button" data-copy="' + esc(j.pitch) + '">' + T('Copiar', 'Copy') + '</button></div>' : '') +
      '<div class="acts">' + (j.url ? '<a class="btn sm" href="' + esc(j.url) + '" target="_blank" rel="noopener">' + T('Ver oferta', 'View role') + ' ↗</a>' : '') + people(j.people) + '</div></div></article>';
  }
  function coRow(c) {
    var st;
    if (c.ats) st = '<div class="s ok">' + ATS_NAME[c.ats] + ' · ' + c.total + T(' ofertas abiertas', ' open roles') + ' · ' + c.roleTotal + T(' de tu área', ' in your field') + (c.roleTotal > c.matches.length ? ' (' + (c.roleTotal - c.matches.length) + T(' fuera de tu zona', ' outside your area') + ')' : '') + '</div>';
    else st = '<div class="s">' + (c.miss === 'url' ? T('No pudimos leer esa URL. Prueba con la de su página de empleo.', 'We couldn’t read that URL. Try their careers page.') : c.miss === 'budget' ? T('Sin comprobar en este escaneo: añade la URL de su página de empleo.', 'Not checked in this scan: add their careers page URL.') : T('No publica en una página de empleo abierta que podamos leer. Busca aquí:', 'Doesn’t publish on an open careers page we can read. Search here:')) + '</div>';
    var l = c.links || {};
    return '<div class="corow"><div><h4>' + esc(c.name) + '</h4>' + st + '</div><div class="acts" style="margin-top:0">' +
      (c.board ? '<a class="li" href="' + esc(c.board) + '" target="_blank" rel="noopener">' + T('Página de empleo', 'Careers page') + ' ↗</a>' : '') +
      (l.linkedinJobs ? '<a class="li" href="' + esc(l.linkedinJobs) + '" target="_blank" rel="noopener">' + LI + T('Ofertas en LinkedIn', 'LinkedIn jobs') + '</a>' : '') +
      (l.infojobs ? '<a class="li" href="' + esc(l.infojobs) + '" target="_blank" rel="noopener">InfoJobs ↗</a>' : '') +
      (l.google ? '<a class="li" href="' + esc(l.google) + '" target="_blank" rel="noopener">Google ↗</a>' : '') +
      people(l.people) + '</div></div>';
  }
  function csv(d) {
    var rows = [[T('Empresa', 'Company'), T('Puesto', 'Role'), T('Ubicación', 'Location'), T('Afinidad', 'Fit'), T('Por qué', 'Why'), T('Ojo', 'Watch out'), T('Frase de apertura', 'Opening line'), T('Oferta', 'Role URL'), T('Contactos (búsqueda LinkedIn)', 'Contacts (LinkedIn search)'), T('Estado', 'Status')]];
    flat(d).forEach(function (j) { rows.push([j.company, j.title, j.location, j.affinity, (j.why || []).join(' / '), j.gap || '', j.pitch || '', j.url || '', (j.people || []).map(function (p) { return p.label + ': ' + p.url; }).join(' | '), T('Por investigar', 'To research')]); });
    var text = '﻿' + rows.map(function (r) { return r.map(function (v) { v = String(v == null ? '' : v); return /[",;\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })); a.download = 'career-radar-' + new Date().toISOString().slice(0, 10) + '.csv'; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000); track('radar_csv');
  }

  /* ---------- idioma y tema ---------- */
  document.querySelectorAll('.pill button').forEach(function (b) { b.onclick = function () { H.setAttribute('data-lang', b.dataset.l); H.lang = b.dataset.l; try { localStorage.setItem('plg-lang', b.dataset.l); } catch (e) { } try { var u = new URL(location.href); if (b.dataset.l === 'en') u.searchParams.set('lang', 'en'); else u.searchParams.delete('lang'); history.replaceState(history.state, '', u.pathname + u.search + u.hash); } catch (e) { } renderProfile(); if (S.last) renderResults(S.last); }; });
  $('themeBtn').onclick = function () { var t = H.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'; H.setAttribute('data-theme', t); try { localStorage.setItem('plg-theme', t); } catch (e) { } };
  restore();
})();
