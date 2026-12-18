// Offline-välimuisti. Kasvata versiota aina, kun julkaiset muutoksia.
const CACHE = 'darts-v4';
const FILES = [
  './', 'index.html', 'style.css', 'tracker.js', 'detector.js', 'app.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'fonts/oswald.woff2'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
