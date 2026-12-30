importScripts('config.js');
// Uses the network first so updates arrive at once, and the saved copy when offline.
const SHELL = 'shell-v4';
const FILES = ['./', 'style.css', 'app.js', 'config.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('shell-') && k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(res => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(SHELL).then(c => c.put(e.request, copy))); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || Response.error())));
});

/* ---------- Payment reminders ---------- */
const money = n => new Intl.NumberFormat(CONFIG.locale, { style: 'currency', currency: CONFIG.currency, maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);
const when = d => d < -1 ? `${-d} days late` : d === -1 ? '1 day late' : d === 0 ? 'due today' : d === 1 ? 'due tomorrow' : `due in ${d} days`;
const line = x => `${x.item}: ${money(x.left)} ${when(x.days)}`;

// The push itself is empty. The details come straight from the family sheet.
async function reminderText() {
  const saved = await (await caches.open('session')).match('session');
  const { apiUrl, code, name } = await saved.json();
  const res = await fetch(apiUrl, { method: 'POST', body: JSON.stringify({ code, name, action: 'reminder' }), signal: AbortSignal.timeout(15000) });
  const { ok, data } = await res.json();
  if (!ok) throw new Error('refused');
  if (!data.length) return ['Reminders are working', 'No payments need attention right now.'];
  if (data.length === 1) return ['Payment ' + when(data[0].days), `${data[0].item}: ${money(data[0].left)}`];
  return [`${data.length} payments to make`, data.slice(0, 4).map(line).join('\n')];
}
self.addEventListener('push', e => e.waitUntil((async () => {
  // iPhone requires a visible notification every time, even if the details cannot load.
  const [title, body] = await reminderText().catch(() => ['Wedding payment due', 'Open the app to see what needs paying.']);
  await self.registration.showNotification(title, { body, icon: 'icon-192.png', tag: 'due' });
})()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const [win] = await self.clients.matchAll({ type: 'window' });
    if (!win) return self.clients.openWindow('./#due');
    win.postMessage('due');
    return win.focus();
  })());
});
