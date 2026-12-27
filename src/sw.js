/* Fan-archive service worker.

   This worker NEVER touches <audio> requests. Live tracks stream directly from R2 (native browser
   media stack); offline tracks are played by page code from local blob: URLs built out of Cache
   Storage, which work on Android, iOS, and desktop without SW range responses, CORS, or network.

   What this worker handles:
   - /yura navigations (including /yura/a/... and /yura/t/... deep links): network-first bounded at
     ~2.5s, falling back to the cached '/yura/' shell offline so the SPA always boots offline.
   - Exact player shell files + /assets/catalogs/: network-first bounded with cache fallback.
   - R2 cover images: cache-first + LRU, plus album covers saved in AUDIO_SAVED.
   Everything else (blog, /timer/, non-R2 images, fetch() downloads, audio) gets no respondWith at all.

   BUILD is stamped at deploy time so every deploy ships a byte-changed worker. */
const BUILD = '__BUILD__';                   // replaced with a timestamp at build (busts the SW each deploy)
const SHELL_C = 'fa-shell-v3';
const DATA_C  = 'fa-data-v3';
const IMG_C   = 'fa-img-v2';
const AUDIO_SAVED = 'fa-audio-saved-v1';   // explicit downloads — kept until the user removes them
const AUDIO_AUTO  = 'fa-audio-auto-v1';    // legacy opportunistic cache — kept so cached tracks stay playable
const IMG_MAX = 240;
const SHELL = [
  '/yura/',
  '/assets/css/root.css',
  '/assets/css/yura.css',
  '/assets/js/player.js',
  '/assets/js/yura-mobile.js',
  '/assets/js/lastfm.js',
  '/assets/catalogs/yura.json',
  '/assets/catalogs/album-notes.json',
  '/assets/catalogs/lyrics/index.json',
];

self.addEventListener('install', e => {
  self.skipWaiting();
  // One optional/unavailable item must never block the shell install.
  e.waitUntil(caches.open(SHELL_C).then(c => Promise.all(SHELL.map(url => c.add(url).catch(() => {})))));
});
self.addEventListener('activate', e => {
  const keep = new Set([SHELL_C, DATA_C, IMG_C, AUDIO_SAVED, AUDIO_AUTO]);
  e.waitUntil(caches.keys()
    // Only remove stale fa-* caches; never touch audio caches or other PWAs (accountability-timer-*).
    .then(ks => Promise.all(ks.filter(k => k.startsWith('fa-') && !keep.has(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function trimCache(name, max) {
  const c = await caches.open(name);
  const keys = await c.keys();
  for (const req of keys.slice(0, keys.length - max)) await c.delete(req);
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);

  if (u.origin !== location.origin) {
    if (req.destination === 'image' && u.hostname.endsWith('.r2.dev')) {
      e.respondWith((async () => {
        const saved = await (await caches.open(AUDIO_SAVED)).match(req, { ignoreVary: true });   // offline album covers
        if (saved) return saved;
        const c = await caches.open(IMG_C);
        const hit = await c.match(req);
        if (hit) return hit;
        try {
          const res = await fetch(req);
          if (res && (res.ok || res.type === 'opaque')) { c.put(req, res.clone()); trimCache(IMG_C, IMG_MAX); }
          return res;
        } catch (err) { return hit || Response.error(); }
      })());
    }
    return;
  }

  const isPlayerPage = u.pathname === '/yura' || u.pathname.startsWith('/yura/');
  const isPlayerAsset = SHELL.includes(u.pathname) || u.pathname.startsWith('/assets/catalogs/') ||
    u.pathname.startsWith('/assets/yura/') || u.pathname === '/assets/css/yura-next.css' ||
    u.pathname === '/assets/js/yura-shell-boot.js';
  if (!isPlayerPage && !isPlayerAsset) return;

  // Network-first, bounded: fresh code on every online open, cached copy within ~2.5s on a dead
  // uplink, cached copy (or '/yura/' shell for deep-link navigations) instantly when offline.
  const serveFresh = async (cacheName, fallbackUrl) => {
    const cached = await caches.match(req);
    let net = null;
    try {
      net = await Promise.race([
        fetch(req).then(res => {
          if (res && res.ok) caches.open(cacheName).then(c => c.put(req, res.clone())).catch(() => {});
          return res;
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('net-timeout')), 2500))
      ]);
    } catch (err) { /* offline, dead uplink, or fetch error → fall through to the cache */ }
    if (net) return net;
    if (cached) return cached;
    if (fallbackUrl) { const shell = await caches.match(fallbackUrl); if (shell) return shell; }
    return Response.error();
  };
  if (req.mode === 'navigate') {
    if (isPlayerPage) e.respondWith(serveFresh(DATA_C, '/yura/'));
    return;
  }
  e.respondWith(serveFresh(u.pathname.startsWith('/assets/catalogs/') ? DATA_C : SHELL_C));
});
