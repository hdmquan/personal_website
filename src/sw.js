/* Fan-archive service worker.

   Static + data + covers:
   - App shell (css/js) + catalog + navigations: network-first, BOUNDED at ~2.5s → every online open
     runs the latest deploy (an update must never land "one open late" — plain SWR kept serving the
     previous build while refreshing, so users testing right after a deploy ran stale code), while
     a dead-but-present uplink can no longer hang the launch on the network for tens of seconds:
     whatever isn't delivered within the timeout comes from cache, instantly when offline.
   - R2 covers (cross-origin images): cache-first + LRU, so re-browsing doesn't re-download art.
   - BUILD is stamped at deploy time so every deploy ships a byte-changed worker → the browser detects
     the update. The open page is never forcibly reloaded.

   Audio (offline playback) — the new part:
   - Two caches: SAVED (explicit per-album downloads written by the page; never auto-evicted) and
     AUTO (opportunistic cache-on-play, LRU-capped). Both are served back with correct byte-range
     (206) responses so seeking works, including on iOS Safari.
   - We only touch audio when the media request is in CORS mode (the page sets crossorigin only after
     it has probed that the R2 media sends CORS headers). Until then audio just streams — nothing here
     runs for it, so behaviour is exactly as before.
   - Auto-cache is gated by a flag the page posts in (persisted so a worker restart recovers it), and
     it reuses the STREAMING bytes (tee) — playing a track caches it with no extra R2 request. */
const BUILD = '__BUILD__';                   // replaced with a timestamp at build (busts the SW each deploy)
const SHELL_C = 'fa-shell-v2';
const DATA_C  = 'fa-data-v2';
const IMG_C   = 'fa-img-v2';
const AUDIO_SAVED = 'fa-audio-saved-v1';   // explicit downloads — kept until the user removes them
const AUDIO_AUTO  = 'fa-audio-auto-v1';    // cache-on-play — LRU-trimmed
const IMG_MAX   = 240;
const AUDIO_MAX = 80;                        // cap for the opportunistic cache only
const CFG_URL = 'https://fa.config/autocache';   // synthetic key that persists the auto-cache flag
// Enough to open the installed player before any network request succeeds. Downloaded audio remains
// opt-in; this is only the compact app shell and its catalogue.
const SHELL = [
  '/yura/',
  '/assets/css/root.css',
  '/assets/css/yura.css',
  '/assets/js/player.js',
  '/assets/js/yura-mobile.js',
  '/assets/js/lastfm.js',
  '/assets/catalogs/yura.json',
  // Optional data fetched on demand online — precache them so a fully offline first open has
  // album notes and the lyrics index too. Install tolerates a 404 on each item.
  '/assets/catalogs/album-notes.json',
  '/assets/catalogs/lyrics/index.json',
];

self.addEventListener('install', e => {
  self.skipWaiting();
  // Do not let one optional/unavailable response prevent the whole installed app shell from being
  // cached — an especially painful failure mode on iOS during a just-completed Home Screen install.
  e.waitUntil(caches.open(SHELL_C).then(c => Promise.all(SHELL.map(url => c.add(url).catch(() => {})))));
});
self.addEventListener('activate', e => {
  const keep = new Set([SHELL_C, DATA_C, IMG_C, AUDIO_SAVED, AUDIO_AUTO]);
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => !keep.has(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// ── auto-cache flag (page → SW), persisted in the AUTO cache so a restart recovers it ──
let autoCache = null;
async function getAutoCache() {
  if (autoCache !== null) return autoCache;
  try { const r = await (await caches.open(AUDIO_AUTO)).match(CFG_URL); autoCache = r ? (await r.text()) === '1' : false; }
  catch (e) { autoCache = false; }
  return autoCache;
}
self.addEventListener('message', e => {
  const d = e.data || {};
  if (d.type === 'autocache') {
    autoCache = !!d.on;
    e.waitUntil(caches.open(AUDIO_AUTO).then(c => c.put(CFG_URL, new Response(autoCache ? '1' : '0'))));
  }
  // Page-requested prefetch of upcoming tracks: put the full file in AUTO so the <audio>
  // element's boundary request is served from Cache Storage. Chromium can refuse new network
  // loads for a backgrounded page (instant media error), but a SW cache hit never touches the
  // network — downloaded/played chains keep advancing no matter how strict the policy gets.
  if (d.type === 'prefetch' && d.url) {
    e.waitUntil((async () => {
      try {
        if (await (await caches.open(AUDIO_SAVED)).match(d.url, { ignoreVary: true })) return;   // explicitly saved
        if (await (await caches.open(AUDIO_AUTO)).match(d.url, { ignoreVary: true })) return;   // already warm
        const res = await fetch(d.url, { mode: 'cors' });
        if (res && res.ok && coversWholeFile(res)) {
          await (await caches.open(AUDIO_AUTO)).put(d.url, await toFull200(res.clone()));
          await trimCache(AUDIO_AUTO, AUDIO_MAX);
        }
      } catch (err) { /* background prefetch attempt failed — the hold-retry ladder backstops */ }
    })());
  }
});

async function trimCache(name, max) {
  const c = await caches.open(name);
  const keys = (await c.keys()).filter(r => r.url !== CFG_URL);   // never trim the config entry
  for (const req of keys.slice(0, keys.length - max)) await c.delete(req);
}

const isAudio = (req, u) => req.destination === 'audio' || /\.(mp3|m4a|aac|ogg|opus|flac|wav)(\?|$)/i.test(u.pathname);

// Build a 206 (or full 200) response from a cached full-file response, honouring the Range header.
async function rangeResponse(fullRes, range) {
  if (!range) return fullRes;
  const buf = await fullRes.clone().arrayBuffer();
  const size = buf.byteLength;
  const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
  let start = m[1] === '' || m[1] == null ? NaN : +m[1];
  let end   = m[2] === '' || m[2] == null ? NaN : +m[2];
  if (isNaN(start)) { if (!isNaN(end)) { start = Math.max(0, size - end); end = size - 1; } else { start = 0; end = size - 1; } }
  else if (isNaN(end)) end = size - 1;
  end = Math.min(end, size - 1);
  if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' } });
  const h = new Headers();
  h.set('Content-Type', fullRes.headers.get('Content-Type') || 'audio/mpeg');
  h.set('Content-Length', String(end - start + 1));
  h.set('Content-Range', `bytes ${start}-${end}/${size}`);
  h.set('Accept-Ranges', 'bytes');
  return new Response(buf.slice(start, end + 1), { status: 206, statusText: 'Partial Content', headers: h });
}

// Normalise any full-file response (200, or a 206 that covers the whole file) into a cacheable 200.
async function toFull200(res) {
  const buf = await res.clone().arrayBuffer();
  const h = new Headers();
  h.set('Content-Type', res.headers.get('Content-Type') || 'audio/mpeg');
  h.set('Content-Length', String(buf.byteLength));
  h.set('Accept-Ranges', 'bytes');
  return new Response(buf, { status: 200, headers: h });
}
function coversWholeFile(res) {
  if (res.status === 200) return true;
  const cr = res.headers.get('Content-Range');
  const mm = cr && /^bytes 0-(\d+)\/(\d+)$/.exec(cr);
  return !!(mm && (+mm[1]) === (+mm[2] - 1));
}

async function handleAudio(e) {
  const req = e.request;
  const url = req.url;
  const range = req.headers.get('range');
  // 1) already cached (saved or auto) → serve with range support
  for (const name of [AUDIO_SAVED, AUDIO_AUTO]) {
    const c = await caches.open(name);
    const hit = await c.match(url, { ignoreVary: true });
    if (hit) return rangeResponse(hit, range);
  }
  // 2) miss → network. Auto-cache the streamed bytes (no extra request) when it's a full-file fetch.
  const wantCache = await getAutoCache();
  const fullReq = !range || /^bytes=0-\s*$/.test(range.trim());
  let net;
  try { net = await fetch(req); } catch (err) { return fetch(req).catch(() => Response.error()); }
  if (wantCache && fullReq && net && (net.status === 200 || net.status === 206) && coversWholeFile(net)) {
    const forCache = net.clone();
    e.waitUntil((async () => {
      try { const c = await caches.open(AUDIO_AUTO); await c.put(url, await toFull200(forCache)); await trimCache(AUDIO_AUTO, AUDIO_MAX); } catch (err) {}
    })());
  }
  return net;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);

  // Cross-origin: audio (CORS mode only) → offline handler; cover images → cache-first LRU; else network.
  if (u.origin !== location.origin) {
    if (isAudio(req, u)) { if (req.mode === 'cors') { e.respondWith(handleAudio(e)); } return; }
    if (req.destination === 'image') {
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

  // Same-origin → network-first, bounded: fresh code on every online open (never one-open-late),
  // but the network may only delay the launch by ~2.5s before the cached copy serves. Offline
  // rejects fast → cache instantly; first-ever open with no cache still goes to the network.
  const serveFresh = async cacheName => {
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
    } catch (e) { /* offline, dead uplink, or fetch error → fall through to the cache */ }
    return net || cached || Response.error();
  };
  if (req.mode === 'navigate' || u.pathname.startsWith('/assets/catalogs/')) {
    e.respondWith(serveFresh(DATA_C));
    return;
  }
  e.respondWith(serveFresh(SHELL_C));
});
