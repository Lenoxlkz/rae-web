/* rae-web service worker: cache-first para modo offline (PWA Android).
 *
 * Regla de versionado: cada vez que CAMBIE un archivo de ASSETS (codegen.js,
 * app.js, estilos…), eleva CACHE (rae-web-vNN) y haz commit junto al cambio.
 * El activate borra la caché anterior, así los navegadores ya instalados
 * reciben la versión nueva en cuanto vuelven a abrir la pestaña. Sin el bump,
 * los usuarios se quedan con los assets viejos de su caché (cache-first)
 * aunque el servidor ya sirva los nuevos.
 */
const CACHE = 'rae-web-v15';
const ASSETS = [
  './',
  './index.html',
  './css/styles.css',
  './js/app.js',
  './js/core/model.js',
  './js/core/parsers.js',
  './js/core/codegen.js',
  './js/core/zip.js',
  './js/core/fixtures-tools.js',
  './js/core/sanitize.js',
  './js/core/schema.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    // verificación de integridad: si un asset falla o devuelve error (404/500
    // u opaque), la instalación falla → el navegador conserva el SW vigente
    // en vez de sustituirlo por una caché a medias.
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return; // no interceptar API externa
  if (e.request.method !== 'GET') return;     // solo cachea lecturas
  e.respondWith(
    caches.match(e.request).then(hit => hit || fetch(e.request).then(resp => {
      // no envenenar la caché con errores u opacas (CDN cross-origin):
      // solo respuestas 200 básicas del propio origen.
      if (resp.status === 200 && resp.type === 'basic') {
        const copy = resp.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
      }
      return resp;
    }).catch(() => caches.match('./index.html')))
  );
});
