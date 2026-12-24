// Service worker: tiene in cache l'app per usarla offline. Risponde dalla cache e intanto
// aggiorna la copia dalla rete, quindi una nuova versione si vede alla riapertura successiva.
const CACHE = 'quaderno-v19';
const SHELL = [
  './', 'index.html', 'style.css', 'config.js', 'manifest.webmanifest',
  'js/app.js', 'js/editor.js', 'js/ink.js', 'js/grid.js', 'js/griddlg.js', 'js/db.js', 'js/sync.js', 'js/pdfdoc.js', 'js/ui.js', 'js/importers.js', 'js/goodnotes.js', 'js/folders.js', 'js/archive.js', 'js/drive.js', 'js/backup.js', 'js/icloud.js',
  'vendor/supabase.js', 'vendor/perfect-freehand.mjs', 'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs', 'vendor/pdf-lib.esm.min.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Supabase va sempre in rete
  e.respondWith(caches.open(CACHE).then(async cache => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || fresh;
  }));
});
