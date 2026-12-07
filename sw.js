const scope = self.registration.scope;
const prefix = 'fuel-log-shell:' + scope + ':';
const cacheName = prefix + '1.0.0';
const url = path => new URL(path, scope).href;
const index = url('index.html');
const files = [
  'index.html', 'style.css', 'app.mjs', 'model.mjs', 'storage.mjs', 'csv.mjs', 'manifest.webmanifest',
  'assets/icon-192.png', 'assets/icon-512.png', 'assets/apple-touch-icon.png',
].map(url);
const assets = new Set(files);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(files.map(file => new Request(file, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const requested = new URL(event.request.url);
  requested.search = '';
  const navigation = event.request.mode === 'navigate' && [scope, index].includes(requested.href);
  if (!navigation && !assets.has(requested.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(navigation ? index : requested.href) || fetch(event.request);
  })());
});
