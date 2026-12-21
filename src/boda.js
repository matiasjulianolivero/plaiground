// Boda de Cris & Iván (/bodacrisivan/): árbol de los deseos y lista de canciones.
// Público y sin cuenta: cualquiera puede leer y añadir; limitado por IP para evitar abusos.
// El dueño (sesión de plaiground) puede borrar entradas: DELETE /api/boda/deseos/:id o /api/boda/canciones/:id
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS boda_deseos (id TEXT PRIMARY KEY, nombre TEXT NOT NULL, texto TEXT NOT NULL, ts INTEGER NOT NULL, ip TEXT)',
  'CREATE TABLE IF NOT EXISTS boda_canciones (id TEXT PRIMARY KEY, clave TEXT NOT NULL, nombre TEXT NOT NULL, temas TEXT NOT NULL, ts INTEGER NOT NULL, ip TEXT)',
  'CREATE TABLE IF NOT EXISTS boda_rsvp (id TEXT PRIMARY KEY, nombre TEXT NOT NULL, viene INTEGER NOT NULL, personas INTEGER NOT NULL, alergias TEXT, mensaje TEXT, email TEXT, novedades INTEGER NOT NULL DEFAULT 0, baja TEXT NOT NULL, ts INTEGER NOT NULL, ip TEXT)',
  'CREATE TABLE IF NOT EXISTS boda_envios (ts INTEGER NOT NULL, asunto TEXT NOT NULL, enviados INTEGER NOT NULL)'
];
const FROM = 'Boda de Cris & Iván <hola@plaigroundmarketing.com>';
let ready = false;
const limpia = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

export function createBoda({ json, readJson, randomToken, sha256, currentUser, isOwner, sendEmail, notifyOwner, emailShell, validEmail, esc }) {
  const pagina = (titulo, texto) => new Response(`<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(titulo)}</title></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#F3E8D6;font-family:Arial,sans-serif;color:#5A3A2E;padding:20px"><div style="max-width:420px;background:#FFF6E8;border-radius:22px;padding:30px;text-align:center;outline:2px dashed #A9B884;outline-offset:-10px"><h1 style="color:#C9683F;font-size:26px">${esc(titulo)}</h1><p style="font-size:17px;line-height:1.5">${esc(texto)}</p><p><a href="/bodacrisivan/" style="color:#4F6A28;font-weight:bold">Volver a la web de la boda</a></p></div></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  function correo(asunto, texto, baja) {
    const parrafos = texto.split(/\n{2,}/).map(p => `<p style="margin:0 0 14px;font-size:16px;line-height:1.55">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
    const inner = `<tr><td style="background:#C9683F;color:#fff;padding:22px 26px"><div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;opacity:.85">Boda de Cris &amp; Iván · 12 de junio de 2027</div><div style="font-size:22px;font-weight:bold;margin-top:6px">${esc(asunto)}</div></td></tr>
<tr><td style="padding:24px 26px 8px;color:#5A3A2E">${parrafos}<p style="margin:18px 0"><a href="https://plaigroundmarketing.com/bodacrisivan/" style="background:#6E8B3D;color:#fff;text-decoration:none;padding:12px 20px;border-radius:22px;font-weight:bold;display:inline-block">Ver la web de la boda</a></p></td></tr>
<tr><td style="padding:6px 26px 22px;font-size:12px;color:#8A7A70">Recibes este correo porque lo pediste al confirmar tu asistencia. <a href="${baja}" style="color:#8A7A70">Darme de baja</a></td></tr>`;
    return { subject: asunto, html: emailShell(inner), text: texto + '\n\nWeb de la boda: https://plaigroundmarketing.com/bodacrisivan/\nDarme de baja: ' + baja };
  }
  async function ipHash(req) {
    return (await sha256('boda|' + (req.headers.get('cf-connecting-ip') || ''))).slice(0, 24);
  }
  async function demasiadas(env, tabla, ip, max) {
    const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${tabla} WHERE ip = ? AND ts > ?`).bind(ip, Date.now() - 3600000).first();
    return (r && r.n) >= max;
  }
  return async function boda(req, env, url, pathname, m) {
    if (!ready) { await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s))); ready = true; }

    const del = pathname.match(/^\/api\/boda\/(deseos|canciones|rsvp)\/([a-f0-9]{16,64})$/);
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
    // Confirmación de asistencia (con correo opcional para novedades)
    if (pathname === '/api/boda/rsvp' && m === 'POST') {
      const b = await readJson(req), nombre = limpia(b.nombre, 60);
      const email = limpia(b.email, 254).toLowerCase(), novedades = b.novedades === true && validEmail(email);
      if (!nombre) return json({ error: 'faltan_datos' }, 400);
      if (email && !validEmail(email)) return json({ error: 'email' }, 400);
      const ip = await ipHash(req);
      if (await demasiadas(env, 'boda_rsvp', ip, 8)) return json({ error: 'demasiados' }, 429);
      const viene = b.viene === true ? 1 : 0, personas = viene ? Math.min(10, Math.max(1, parseInt(b.personas, 10) || 1)) : 0;
      const alergias = limpia(b.alergias, 200), mensaje = limpia(b.mensaje, 500);
      await env.DB.prepare('INSERT INTO boda_rsvp (id, nombre, viene, personas, alergias, mensaje, email, novedades, baja, ts, ip) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .bind(randomToken(12), nombre, viene, personas, alergias, mensaje, email || null, novedades ? 1 : 0, randomToken(16), Date.now(), ip).run();
      await notifyOwner(env, `💍 ${nombre} ${viene ? 'viene a la boda (' + personas + ')' : 'no puede venir a la boda'}`, [['Nombre', nombre], ['Viene', viene ? 'Sí' : 'No'], ['Personas', viene ? String(personas) : ''], ['Menú especial', alergias], ['Mensaje', mensaje], ['Correo', email], ['Novedades', novedades ? 'Sí, quiere recibirlas' : '']], email || undefined);
      return json({ ok: true });
    }
    if (pathname === '/api/boda/baja' && m === 'GET') {
      const t = url.searchParams.get('t') || '';
      if (/^[a-f0-9]{32}$/.test(t)) {
        const r = await env.DB.prepare('SELECT email FROM boda_rsvp WHERE baja = ?').bind(t).first();
        if (r && r.email) await env.DB.prepare('UPDATE boda_rsvp SET novedades = 0 WHERE email = ?').bind(r.email).run();
      }
      return pagina('Te has dado de baja', 'Ya no recibirás más correos con novedades de la boda. ¡Gracias!');
    }
    // Panel de los novios (solo el dueño de plaiground, con sesión iniciada)
    if (pathname === '/api/boda/admin' || pathname === '/api/boda/novedad') {
      const u = await currentUser(req, env);
      if (!u) return json({ error: 'unauthorized' }, 401);
      if (!isOwner(env, u)) return json({ error: 'forbidden' }, 403);
      if (pathname === '/api/boda/admin' && m === 'GET') {
        const [r, d, c, e] = await Promise.all([
          env.DB.prepare('SELECT id, nombre, viene, personas, alergias, mensaje, email, novedades, ts FROM boda_rsvp ORDER BY ts DESC LIMIT 1000').all(),
          env.DB.prepare('SELECT id, nombre, texto, ts FROM boda_deseos ORDER BY ts DESC LIMIT 1000').all(),
          env.DB.prepare('SELECT id, nombre, temas, ts FROM boda_canciones ORDER BY ts DESC LIMIT 1000').all(),
          env.DB.prepare('SELECT ts, asunto, enviados FROM boda_envios ORDER BY ts DESC LIMIT 50').all()
        ]);
        return json({ rsvp: r.results, deseos: d.results, canciones: c.results.map(x => { let t = []; try { t = JSON.parse(x.temas); } catch (er) {} return { ...x, temas: t }; }), envios: e.results, correo: env.RESEND_API_KEY ? 'ok' : 'falta_resend' });
      }
      if (pathname === '/api/boda/novedad' && m === 'POST') {
        const b = await readJson(req), asunto = limpia(b.asunto, 120), texto = String(b.texto || '').replace(/\r/g, '').trim().slice(0, 5000);
        if (!asunto || !texto) return json({ error: 'faltan_datos' }, 400);
        if (!env.RESEND_API_KEY) return json({ error: 'falta_resend' }, 503);
        const base = (env.APP_URL || url.origin).replace(/\/$/, '');
        if (b.prueba === true) {
          const ok = await sendEmail(env, u.email, Object.assign(correo('[Prueba] ' + asunto, texto, base + '/api/boda/baja?t=prueba'), { from: FROM, kind: 'boda' }));
          return json({ ok, enviados: ok ? 1 : 0, prueba: true });
        }
        const { results } = await env.DB.prepare('SELECT email, MAX(baja) AS baja FROM boda_rsvp WHERE novedades = 1 AND email IS NOT NULL GROUP BY email').all();
        let enviados = 0;
        for (const r of results) {
          if (await sendEmail(env, r.email, Object.assign(correo(asunto, texto, base + '/api/boda/baja?t=' + r.baja), { from: FROM, kind: 'boda' }))) enviados++;
        }
        await env.DB.prepare('INSERT INTO boda_envios (ts, asunto, enviados) VALUES (?, ?, ?)').bind(Date.now(), asunto, enviados).run();
        return json({ ok: true, enviados, total: results.length });
      }
    }
    return json({ error: 'not_found' }, 404);
  };
}
