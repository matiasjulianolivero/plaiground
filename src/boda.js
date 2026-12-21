// Boda de Cris & Iván (/bodacrisivan/): árbol de los deseos y lista de canciones.
// Público y sin cuenta: cualquiera puede leer y añadir; limitado por IP para evitar abusos.
// El dueño (sesión de plaiground) puede borrar entradas: DELETE /api/boda/deseos/:id o /api/boda/canciones/:id
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS boda_deseos (id TEXT PRIMARY KEY, nombre TEXT NOT NULL, texto TEXT NOT NULL, ts INTEGER NOT NULL, ip TEXT)',
  'CREATE TABLE IF NOT EXISTS boda_canciones (id TEXT PRIMARY KEY, clave TEXT NOT NULL, nombre TEXT NOT NULL, temas TEXT NOT NULL, ts INTEGER NOT NULL, ip TEXT)'
];
let ready = false;
const limpia = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

export function createBoda({ json, readJson, randomToken, sha256, currentUser, isOwner }) {
  async function ipHash(req) {
    return (await sha256('boda|' + (req.headers.get('cf-connecting-ip') || ''))).slice(0, 24);
  }
  async function demasiadas(env, tabla, ip, max) {
    const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${tabla} WHERE ip = ? AND ts > ?`).bind(ip, Date.now() - 3600000).first();
    return (r && r.n) >= max;
  }
  return async function boda(req, env, url, pathname, m) {
    if (!ready) { await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s))); ready = true; }

    const del = pathname.match(/^\/api\/boda\/(deseos|canciones)\/([a-f0-9]{16,64})$/);
    if (del && m === 'DELETE') {
      const u = await currentUser(req, env);
      if (!u || !isOwner(env, u)) return json({ error: 'forbidden' }, 403);
      await env.DB.prepare(`DELETE FROM boda_${del[1]} WHERE id = ?`).bind(del[2]).run();
      return json({ ok: true });
    }

    if (pathname === '/api/boda/deseos') {
      if (m === 'GET') {
        const { results } = await env.DB.prepare('SELECT id, nombre, texto, ts FROM boda_deseos ORDER BY ts ASC LIMIT 400').all();
        return json(results.map(r => ({ id: r.id, nombre: r.nombre, texto: r.texto, t: r.ts })));
      }
      if (m === 'POST') {
        const b = await readJson(req), nombre = limpia(b.nombre, 40), texto = String(b.texto == null ? '' : b.texto).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 200);
        if (!nombre || !texto) return json({ error: 'faltan_datos' }, 400);
        const ip = await ipHash(req);
        if (await demasiadas(env, 'boda_deseos', ip, 8)) return json({ error: 'demasiados' }, 429);
        const id = randomToken(12);
        await env.DB.prepare('INSERT INTO boda_deseos (id, nombre, texto, ts, ip) VALUES (?, ?, ?, ?, ?)').bind(id, nombre, texto, Date.now(), ip).run();
        return json({ ok: true, id });
      }
    }

    if (pathname === '/api/boda/canciones') {
      if (m === 'GET') {
        const { results } = await env.DB.prepare('SELECT id, nombre, temas, ts FROM boda_canciones ORDER BY ts ASC LIMIT 400').all();
        return json(results.map(r => { let t = []; try { t = JSON.parse(r.temas); } catch (e) {} return { id: r.id, nombre: r.nombre, temas: t, ts: r.ts }; }));
      }
      if (m === 'POST') {
        const b = await readJson(req), nombre = limpia(b.nombre, 40);
        const temas = (Array.isArray(b.temas) ? b.temas : []).slice(0, 6).map(x => ({ t: limpia(x && x.t, 80), a: limpia(x && x.a, 60) })).filter(x => x.t);
        if (!nombre || !temas.length) return json({ error: 'faltan_datos' }, 400);
        // Quien ya envió su lista la cambia con su clave (guardada en su navegador)
        const id = /^[a-f0-9]{24}$/.test(b.id || '') ? b.id : null, clave = /^[a-f0-9]{32}$/.test(b.clave || '') ? b.clave : null;
        if (id && clave) {
          const r = await env.DB.prepare('UPDATE boda_canciones SET nombre = ?, temas = ?, ts = ? WHERE id = ? AND clave = ?').bind(nombre, JSON.stringify(temas), Date.now(), id, await sha256(clave)).run();
          if (r.meta && r.meta.changes) return json({ ok: true, id, clave });
        }
        const ip = await ipHash(req);
        if (await demasiadas(env, 'boda_canciones', ip, 8)) return json({ error: 'demasiados' }, 429);
        const nid = randomToken(12), nclave = randomToken(16);
        await env.DB.prepare('INSERT INTO boda_canciones (id, clave, nombre, temas, ts, ip) VALUES (?, ?, ?, ?, ?, ?)').bind(nid, await sha256(nclave), nombre, JSON.stringify(temas), Date.now(), ip).run();
        return json({ ok: true, id: nid, clave: nclave });
      }
    }
    return json({ error: 'not_found' }, 404);
  };
}
