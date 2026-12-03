/* 网络优先：能联网就用最新文件；断网才回落到缓存。跨域 API 一律直连不缓存。 */
const CACHE = 'c4-v3';
const ASSETS = ['./', './index.html', './style.css', './app.js', './data.js', './dict.js',
  './answers.js', './icon-192.png', './icon-512.png', './manifest.webmanifest',
  './lib/pdf.min.js', './lib/pdf.worker.min.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(ASSETS).catch(() => {}))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
      return r;
    }).catch(() => caches.match(e.request).then(hit => hit || Response.error()))
  );
});
