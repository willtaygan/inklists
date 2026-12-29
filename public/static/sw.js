// Keeps the screens on the phone so InkLists opens without a signal. List data is never cached here;
// it lives in the phone's database (core.js). The server fills in the build name.
const CACHE = 'inklists-__BUILD__';
const SCREENS = ['/', '/app.js', '/core.js', '/app.css', '/manifest.webmanifest', '/icon-180.png'];

self.addEventListener('install', e => e.waitUntil((async () => {
  await (await caches.open(CACHE)).addAll(SCREENS.map(u => new Request(u, { cache: 'reload' })));
  await self.skipWaiting();
})()));

self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !SCREENS.includes(url.pathname)) return;
  e.respondWith((async () => (await (await caches.open(CACHE)).match(url.pathname)) ?? fetch(e.request))());
});
