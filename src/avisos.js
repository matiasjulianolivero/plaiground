/* Avisos de Mi Agenda. La app calcula qué avisar y a qué hora; aquí solo se guarda la lista y se envía cuando toca. */
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS agenda_push (endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS agenda_avisos (user_id TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, t TEXT NOT NULL, d TEXT NOT NULL, sent_at INTEGER, PRIMARY KEY (user_id, id))',
  'CREATE INDEX IF NOT EXISTS agenda_avisos_at ON agenda_avisos (sent_at, at)',
  'CREATE TABLE IF NOT EXISTS agenda_vapid (id INTEGER PRIMARY KEY, pub TEXT NOT NULL, priv TEXT NOT NULL)'
];
const MAX_DEVICES = 8, MAX_ITEMS = 12, LATE = 60 * 6e4, RECENT = 10 * 6e4;
// Solo servicios de avisos conocidos: el servidor nunca llama a una dirección cualquiera
const HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const okEndpoint = s => { try { const u = new URL(s); return s.length < 1000 && u.protocol === 'https:' && !u.port && HOSTS.some(h => h.test(u.hostname)); } catch (e) { return false; } };
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const txt = s => b64u(new TextEncoder().encode(s));
let ready = false;
async function ensure(db) { if (ready) return; await db.batch(SCHEMA.map(s => db.prepare(s))); ready = true; }
async function vapid(db) {
  let row = await db.prepare('SELECT pub, priv FROM agenda_vapid WHERE id = 1').first();
  if (!row) {
    const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    await db.prepare('INSERT OR IGNORE INTO agenda_vapid (id, pub, priv) VALUES (1, ?, ?)')
      .bind(b64u(await crypto.subtle.exportKey('raw', k.publicKey)), JSON.stringify(await crypto.subtle.exportKey('jwk', k.privateKey))).run();
    row = await db.prepare('SELECT pub, priv FROM agenda_vapid WHERE id = 1').first();
  }
  return row;
}
async function send(env, keys, endpoint, now) {
  const key = await crypto.subtle.importKey('jwk', JSON.parse(keys.priv), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = txt(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' + txt(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: env.APP_URL || 'https://plaigroundmarketing.com' }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(head));
  return fetch(endpoint, { method: 'POST', headers: { TTL: '3600', Urgency: 'high', Authorization: `vapid t=${head}.${b64u(sig)}, k=${keys.pub}` } });
}
export async function avisosApi(req, env, user, pathname, m, { json, readJson }) {
  const db = env.DB; await ensure(db);
  if (pathname === '/api/agenda/push') {
    if (m === 'GET') {
      const n = await db.prepare('SELECT COUNT(*) AS n FROM agenda_push WHERE user_id = ?').bind(user.id).first();
      return json({ key: (await vapid(db)).pub, devices: n.n });
    }
    const ep = String((await readJson(req)).endpoint || '');
    if (m === 'DELETE') { await db.prepare('DELETE FROM agenda_push WHERE endpoint = ? AND user_id = ?').bind(ep, user.id).run(); return json({ ok: true }); }
    if (m === 'POST') {
      if (!okEndpoint(ep)) return json({ error: 'invalid_endpoint' }, 400);
      await db.batch([
        db.prepare('INSERT INTO agenda_push (endpoint, user_id, created_at) VALUES (?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, created_at = excluded.created_at').bind(ep, user.id, Date.now()),
        db.prepare('DELETE FROM agenda_push WHERE user_id = ?1 AND endpoint NOT IN (SELECT endpoint FROM agenda_push WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2)').bind(user.id, MAX_DEVICES)
      ]);
      return json({ ok: true });
    }
  }
  if (pathname === '/api/agenda/avisos') {
    const now = Date.now();
    if (m === 'GET') {
      const { results } = await db.prepare('SELECT id, t, d FROM agenda_avisos WHERE user_id = ? AND sent_at > ? ORDER BY sent_at DESC LIMIT 3').bind(user.id, now - RECENT).all();
      return json({ items: results });
    }
    if (m === 'POST') {
      const L = (await readJson(req)).items;
      if (!Array.isArray(L) || L.length > MAX_ITEMS || L.some(x => !x || !/^[\w-]{1,40}$/.test(x.id) || !(x.at > now - LATE && x.at < now + 3 * 864e5) || !x.t || !x.d)) return json({ error: 'invalid_items' }, 400);
      // La lista nueva sustituye a lo pendiente; lo ya enviado no se repite
      await db.batch([
        db.prepare('DELETE FROM agenda_avisos WHERE user_id = ? AND (sent_at IS NULL OR sent_at < ?)').bind(user.id, now - 7 * 864e5),
        ...L.map(x => db.prepare('INSERT OR IGNORE INTO agenda_avisos (user_id, id, at, t, d) VALUES (?,?,?,?,?)').bind(user.id, x.id, Math.round(x.at), String(x.t).slice(0, 80), String(x.d).slice(0, 240)))
      ]);
      return json({ ok: true });
    }
  }
  return json({ error: 'not_found' }, 404);
}
/* Cada minuto: envía lo que ya toca. Se marca antes de enviar para que nunca salga dos veces. */
export async function avisosRun(env, now = Date.now()) {
  const db = env.DB; await ensure(db);
  const { results } = await db.prepare('UPDATE agenda_avisos SET sent_at = ?1 WHERE sent_at IS NULL AND at <= ?1 AND at > ?2 RETURNING user_id').bind(now, now - LATE).all();
  if (!results.length) return 0;
  const keys = await vapid(db); let n = 0;
  for (const uid of new Set(results.map(r => r.user_id))) {
    const dev = (await db.prepare('SELECT endpoint FROM agenda_push WHERE user_id = ?').bind(uid).all()).results;
    for (const { endpoint } of dev) {
      try {
        const r = await send(env, keys, endpoint, now);
        if (r.ok) n++;
        else if (r.status === 404 || r.status === 410) await db.prepare('DELETE FROM agenda_push WHERE endpoint = ?').bind(endpoint).run();
        else console.error('aviso no enviado', r.status);
      } catch (e) { console.error('aviso no enviado', e && e.message); }
    }
  }
  return n;
}
export async function avisosDelete(env, user) {
  await ensure(env.DB);
  await env.DB.batch(['agenda_push', 'agenda_avisos'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(user.id)));
}
