// Al publicar una versión nueva: subir V aquí y los ?v= de index.html (app.js los hereda).
const V = '10', C = 'here-v' + V, q = '?v=' + V;
const F = ['./', 'manifest.json', 'icon.svg', 'icon-180.png',
  ...['style.css', 'app.js', 'lib/d3.min.js', 'lib/topojson-client.min.js',
    'data/iso.json', 'data/continents.json', 'data/countries110.json', 'data/countries.json', 'data/cities.json', 'data/admin1.json',
    'data/earth-day-lo.webp', 'data/earth-day.webp', 'data/earth-night-lo.webp', 'data/earth-night.webp'].map(f => f + q),
  ...['sans-latin-400', 'sans-latin-500', 'sans-latin-600', 'sans-latin-ext-400', 'sans-latin-ext-500', 'sans-latin-ext-600', 'mono-latin-500'].map(f => `fonts/ibm-plex-${f}-normal.woff2`)];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(F)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('here-') && x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim())));
const put = (key, r) => { if (r.ok) { const c = r.clone(); caches.open(C).then(x => x.put(key, c)); } return r; };
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (e.request.mode === 'navigate') {          // la página: red primero, copia si no hay red o tarda
    const net = fetch(u.href, { cache: 'no-cache' }).then(r => put('./', r));
    const slow = new Promise(res => setTimeout(res, 3000)).then(() => caches.match('./')).then(r => r || net);
    e.respondWith(Promise.race([net, slow]).catch(() => caches.match('./')));
    return;
  }
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(n => put(e.request, n))));  // lo versionado: copia primero
});
