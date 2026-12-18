/* Mi Agenda: solo muestra avisos. No guarda páginas en caché, así la app siempre carga la última versión. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => e.waitUntil((async () => {
  // El aviso llega vacío: el texto se pide al servidor con tu sesión, sin pasar por Google ni Apple
  let L = [];
  try { const r = await fetch('/api/agenda/avisos', { credentials: 'same-origin', cache: 'no-store' }); if (r.ok) L = (await r.json()).items || []; } catch (x) {}
  if (!L.length) L = [{ id: 'gen', t: 'Mi Agenda', d: 'Tienes algo que mirar en tu día.' }];
  await Promise.all(L.map(a => self.registration.showNotification(a.t, { body: a.d, tag: a.id, icon: '/miagendafit/icon-192.png', badge: '/miagendafit/icon-192.png', lang: 'es', data: { ir: String(a.id).startsWith('cena') ? 'dieta' : String(a.id).startsWith('tr') ? 'entreno' : 'hoy' } })));
})()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = '/miagendafit/#' + ((e.notification.data || {}).ir || 'hoy');
  e.waitUntil((async () => {
    const w = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find(c => new URL(c.url).pathname.startsWith('/miagendafit/'));
    if (w) { try { await w.navigate(url); } catch (x) {} return w.focus(); }
    return self.clients.openWindow(url);
  })());
});
