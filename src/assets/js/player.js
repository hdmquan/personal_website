/* ===========================================================================
   Shared fan-archive player engine.
   Design/layout live in the page's own HTML + CSS; this file is the behaviour only.

   Page contract (elements this engine requires):
     #shelf #album-view #album-head #track-list #stat-line #stat-info #stat-tip
     #shelf-controls #search #year-filter .seg-btn
     #yura-page #yura-hero #home-btn #back-btn #dark-toggle #kb-hint
     #np-bar #np-cover #np-title #np-meta #np-seek (+buf/fill/thumb/tip)
     #np-play #np-prev #np-next #np-shuffle #np-mute #np-vol-slider
   Config: window.__ARTIST__ = { name, mediaArtist, catalog }
   ======================================================================== */
(function () {
  'use strict';
  const ART = window.__ARTIST__ || {};
  // Build id stamped at deploy (catalog-build.js). Shown in the settings footer so a maintainer
  // can instantly tell whether a device runs the deployed code — "is it deployed?" ends here.
  const APP_BUILD = '__APPBUILD__';
  // Same-origin catalog copy (R2 sends no CORS headers, so a cross-origin fetch
  // is blocked). Audio/cover URLs inside still point at R2 and load as media.
  const CATALOG = ART.catalog;
  // Optional media proxy: a Cloudflare Worker that fronts R2 with CORS + byte-range (see
  // infra/media-worker). Used ONLY for fetch() downloads/probes that save tracks into AUDIO_SAVED.
  // Live <audio> streaming always uses the direct R2 URL without crossOrigin (native media stack).
  const MEDIA = (ART.media || '').replace(/\/+$/, '');
  const mediaURL = u => { if (!MEDIA || !u) return u; try { const p = new URL(u, location.href); return p.origin === location.origin ? u : MEDIA + p.pathname; } catch (e) { return u; } };

  /* ── State ─────────────────────────────────────── */
  let ALB = [];
  let view = 'shelf';
  let openAlbum = -1;
  let queue = [];               // authoritative session queue: history · now · upcoming
  let qi = -1;
  let stream = [];              // source playlist used to build/rebuild the session queue
  let streamStart = 0;          // index in `stream` represented by queue[0]
  const Q_AHEAD = 30, Q_BEHIND = 30;
  let shuffle = false;
  let seeking = false;
  let wantPlay = false;         // user *intends* playback (for interruption resume)
  let excludeInst = false;      // skip instrumental tracks in auto-generated queues
  let loopMode = 0;             // 0 = off, 1 = loop album (dot — confines queue to the current album), 2 = loop one track
  let sleepTimer = null, sleepEndOfTrack = false;   // sleep timer (queue panel)
  let queueMode = 'album';      // 'album' (continue to next album on end) | 'all'
  let npScreen = false;         // the full-screen now-playing view is open (own route #np=ai.ti)
  let pendingSeek = null;       // currentTime to apply once metadata loads (restore)
  let shelfScroll = 0;          // remember scroll when entering an album

  const SLUG = (location.pathname.match(/\/([^/]+)\//) || [])[1] || 'player';
  const LS = 'fa:' + SLUG;      // localStorage namespace, per artist

  // Pretty-URL routing. The address bar mirrors the shareable links — /yura/a/<slug> for an album,
  // /yura/t/<slug>/<ti> for a track — instead of the old #a=/#np= hashes. APP_BASE is captured at
  // load (before History API rewrites the path) so it survives pushState; slugToIdx maps an album's
  // share_slug back to its catalog index and is filled once the catalog loads.
  const APP_BASE = location.pathname.replace(/[^/]*$/, '');   // e.g. '/yura/'
  let slugToIdx = Object.create(null);
  let routing = false;          // true while applyRoute() syncs views from the URL (suppresses nav writes)
  const DEFAULT_TITLE = document.title;

  const audio = new Audio();
  audio.preload = 'none';
  audio.volume = 0.85;
  // Where supported, tell the OS that this is long-form media rather than a short UI sound.
  // This is progressive enhancement only: browsers that lack AudioSession keep normal <audio> behavior.
  function activateOSAudio() {
    try { if (navigator.audioSession && 'type' in navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
  }

  /* ── Persistence ───────────────────────────────── */
  const save = (k, v) => { try { localStorage.setItem(LS + ':' + k, JSON.stringify(v)); } catch (e) {} };
  const load = (k) => { try { return JSON.parse(localStorage.getItem(LS + ':' + k)); } catch (e) { return null; } };
  function saveSettings() { save('settings', { vol: Math.round(audio.volume * 100), muted: audio.muted, shuffle, loopMode, excludeInst }); }
  let npSaveT = 0;
  const persistedTrack = x => {
    const a = ALB[x.ai], t = a && a.tracks[x.ti];
    return a && t ? [a.share_slug || a.title, t.track || String(x.ti)] : null;
  };
  function saveNowPlaying() {
    if (!queue.length || qi < 0) { save('np', null); return; }
    // Catalogue positions change whenever releases are inserted or sorted differently. Persist the
    // public album slug plus the catalogue track number instead of brittle numeric array positions.
    save('np', {
      v: 2,
      q: queue.map(persistedTrack).filter(Boolean), qi, sh: shuffle, t: Math.floor(audio.currentTime || 0),
      // Keep the continuation source separately from the visible queue. This preserves pending
      // albums after a restart without turning the queue UI into a 1,000-row catalogue listing.
      src: stream.map(persistedTrack).filter(Boolean), ss: streamStart,
    });
  }

  /* ── Elements ──────────────────────────────────── */
  const $ = s => document.querySelector(s);
  const shelf = $('#shelf'), albumView = $('#album-view'), albumHead = $('#album-head'),
        trackList = $('#track-list'), statLine = $('#stat-line'), controls = $('#shelf-controls'),
        searchEl = $('#search');
  const npBar = $('#np-bar'), npCover = $('#np-cover'), npTitle = $('#np-title'),
        npTitleIn = $('#np-title-in'), npMeta = $('#np-meta'), npTip = $('#np-seek-tip'),
        npSeek = $('#np-seek'), npFill = $('#np-seek-fill'), npThumb = $('#np-seek-thumb'),
        npBuf = $('#np-seek-buf'), npPlay = $('#np-play'), kbHint = $('#kb-hint');

  const fmt = s => { s = Math.max(0, Math.floor(s||0)); return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); };
  const fmtLong = s => { s = Math.floor(s||0); const h = Math.floor(s/3600), m = Math.round((s%3600)/60); return h ? h+' hr '+m+' min' : m+' min'; };
  const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const fmtDate = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso)); return m ? (+m[3]) + ' ' + MON[+m[2]-1] + ' ' + m[1] : String(iso); };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const disp = t => t.instrumental ? t.title.replace(/\s*\[Instrumental\]\s*$/i, '') : t.title;
  // Display/scrobble metadata may use a canonical external release title while local lyrics and
  // notes retain their historical archive key.
  const archiveTitle = a => a.archive_title || a.title;
  const COPY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  // per-album purchase / source link (round icon) — only if the catalog provides one
  function buyLink(a) {
    const url = a.booth_url || a.source_url; if (!url) return '';
    const label = a.booth_url ? 'Buy on BOOTH' : 'Official page';
    return `<a class="ah-buy" href="${esc(url)}" target="_blank" rel="noopener" aria-label="${label}" title="${label}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
    </a>`;
  }

  /* ── Offline / downloads ───────────────────────────────────────────────────────
     Explicit per-album downloads live in AUDIO_SAVED (keyed by Worker URL so CORS fetch can write
     them). Legacy builds also cached played/prefetched tracks in AUDIO_AUTO. We read BOTH and play
     any cached track via a local blob: URL — which uses the native media stack directly on the
     cached bytes (no network, no CORS, no service-worker interception). */
  const AUDIO_SAVED = 'fa-audio-saved-v1';
  const AUDIO_AUTO  = 'fa-audio-auto-v1';
  const DL_CONC = 2;                 // throttle: at most N parallel track fetches, to protect R2
  let offlineOK = null;              // null = probing, true/false after probe resolves
  const dlState = {};                // ai → { total, done, active, abort }
  const openC = n => caches.open(n);
  const albumUrls = ai => (ALB[ai]?.tracks || []).filter(t => t.url).map(t => mediaURL(t.url));

  // ── Local cache playback (blob: URLs) ──
  // Android's native MediaPlayer can fetch https:// media outside Chromium's network stack (bypassing
  // Service Workers entirely), so offline playback resolves bytes in the page and hands <audio> a
  // blob: URL. blob: URLs are local, seekable, same-origin, and never touch network or CORS.
  const AUDIO_CACHE_NAMES = [AUDIO_SAVED, AUDIO_AUTO];   // lookup priority: explicit downloads first
  const AUDIO_EXT_RE = /\.(mp3|m4a|aac|ogg|opus|flac|wav)$/i;
  const trackPath = u => { try { return new URL(u).pathname; } catch (e) { return String(u || ''); } };
  let cachedPathMap = new Map(), audioCacheIndexReady = false, audioCacheIndexP = null;
  let currentBlobUrl = null, srcToken = 0, cacheFallbackDone = false;

  function refreshAudioCacheIndex(force) {
    if (audioCacheIndexP && !force) return audioCacheIndexP;
    audioCacheIndexP = (async () => {
      const map = new Map();
      try {
        if ('caches' in window) {
          for (const name of AUDIO_CACHE_NAMES) {
            const c = await openC(name);
            for (const req of await c.keys()) {
              try {
                const p = new URL(req.url).pathname;
                if (AUDIO_EXT_RE.test(p) && !map.has(p)) map.set(p, { cache: name, key: req.url });
              } catch (e) {}
            }
          }
        }
      } catch (e) {}
      cachedPathMap = map;
      audioCacheIndexReady = true;
      audioCacheIndexP = null;
      return map;
    })();
    return audioCacheIndexP;
  }

  async function findCachedAudio(u) {
    const p = trackPath(u);
    if (!p || !('caches' in window)) return null;
    const known = cachedPathMap.get(p);
    if (known) {
      try {
        const res = await (await openC(known.cache)).match(known.key, { ignoreVary: true });
        if (res) return res;
      } catch (e) {}
    }
    // Index stale or not built yet → scan both buckets directly by pathname (covers Worker/R2 URL keys).
    for (const name of AUDIO_CACHE_NAMES) {
      try {
        const c = await openC(name);
        for (const req of await c.keys()) {
          if (trackPath(req.url) !== p) continue;
          const res = await c.match(req, { ignoreVary: true });
          if (res) {
            cachedPathMap.set(p, { cache: name, key: req.url });
            audioCacheIndexReady = true;
            return res;
          }
        }
      } catch (e) {}
    }
    return null;
  }

  async function loadCachedBlobUrl(u) {
    const res = await findCachedAudio(u);
    if (!res) return null;
    try { return URL.createObjectURL(await res.blob()); } catch (e) { return null; }
  }

  function revokeBlobLater(u) { if (u) setTimeout(() => { try { URL.revokeObjectURL(u); } catch (e) {} }, 5000); }
  function setAudioSrc(u) {
    const prev = currentBlobUrl;
    if (u) audio.src = u; else audio.removeAttribute('src');
    currentBlobUrl = u && u.indexOf('blob:') === 0 ? u : null;
    if (prev && prev !== currentBlobUrl) revokeBlobLater(prev);
  }
  function isBlobSrc() { return !!currentBlobUrl && audio.src === currentBlobUrl; }
  function shouldUseLocalCopy(q) {
    const t = q && ALB[q.ai] && ALB[q.ai].tracks[q.ti];
    if (!t) return false;
    return navigator.onLine === false || (audioCacheIndexReady && cachedPathMap.has(trackPath(t.url)));
  }
  function applyDirectSource(t, autoplay) {
    srcToken++;   // invalidate any in-flight cache resolution
    setAudioSrc(t.url);
    sourceLoading = true;
    audio.load();
    if (autoplay) requestPlayback();
  }
  function applyBlobPlayback(url, pos, autoplay, explicit) {
    cancelPlayAttempt();
    pendingSeek = (pos && pos >= 1) ? pos : null;
    setAudioSrc(url);
    sourceLoading = true; interrupted = false; fatalRetried = false; stallRecoveries = 0;
    lastCT = pos || 0; lastCTAt = Date.now();
    wantPlay = !!autoplay;
    setPlaybackState(wantPlay ? 'loading' : 'paused');
    audio.load();
    if (wantPlay) requestPlayback(explicit);
  }
  function offlineUnavailable(msg) {
    sourceLoading = false; wantPlay = false; interrupted = false;
    setPlaybackState('paused'); saveNowPlaying();
    toast(msg || 'Track not downloaded — unavailable offline');
  }
  function playCachedTrack(q, pos, autoplay, explicit, allowDirect) {
    const t = q && ALB[q.ai] && ALB[q.ai].tracks[q.ti];
    if (!t) return false;
    const token = ++srcToken;
    sourceLoading = true;
    audio.pause();
    setPlaybackState(autoplay && wantPlay ? 'loading' : 'paused');
    loadCachedBlobUrl(t.url).then(url => {
      if (token !== srcToken) { revokeBlobLater(url); return; }
      const shouldPlay = !!autoplay && wantPlay;
      if (url) {
        cacheFallbackDone = true;
        applyBlobPlayback(url, pos, shouldPlay, explicit);
      } else if (allowDirect && navigator.onLine !== false) {
        applyDirectSource(t, shouldPlay);
      } else {
        offlineUnavailable();
      }
    }).catch(() => {
      if (token !== srcToken) return;
      const shouldPlay = !!autoplay && wantPlay;
      if (allowDirect && navigator.onLine !== false) applyDirectSource(t, shouldPlay);
      else offlineUnavailable();
    });
    return true;
  }
  // Returns true when it takes full ownership of recovery (offline); online kicks a non-blocking
  // cache lookup and lets normal error/buffering handling continue unless a local copy is found.
  function recoverViaLocalCache() {
    if (cacheFallbackDone) return false;
    const q = queue[qi]; if (!q) return false;
    const pos = (pendingSeek != null ? pendingSeek : audio.currentTime) || 0;
    if (navigator.onLine === false) {
      cacheFallbackDone = true;
      playCachedTrack(q, pos, true, false, false);
      return true;
    }
    const t = ALB[q.ai] && ALB[q.ai].tracks[q.ti];
    if (!t) return false;
    cacheFallbackDone = true;
    const token = srcToken;
    loadCachedBlobUrl(t.url).then(url => {
      if (!url) return;
      if (token !== srcToken || !wantPlay) { revokeBlobLater(url); return; }
      applyBlobPlayback(url, pos, true, false);
    }).catch(() => {});
    return false;
  }
  // ── End local cache playback ──

  refreshAudioCacheIndex();

  async function probeOffline() {
    refreshAudioCacheIndex(true);
    if (!('caches' in window) || !('serviceWorker' in navigator)) { offlineOK = false; syncOfflineUI(); return; }
    if (!MEDIA) { offlineOK = false; syncOfflineUI(); return; }   // no proxy configured → no offline
    let sample = null;
    for (const a of ALB) { const t = (a.tracks || []).find(x => x.url); if (t) { sample = mediaURL(t.url); break; } }
    if (!sample) { offlineOK = false; syncOfflineUI(); return; }
    try {
      // fetch() has request destination '' → SW leaves this CORS probe straight on the network.
      const r = await fetch(sample, { method: 'GET', headers: { Range: 'bytes=0-1' }, mode: 'cors', cache: 'no-store' });
      offlineOK = !!(r && (r.ok || r.status === 206));
    } catch (e) { offlineOK = false; }
    if (offlineOK) requestPersist();   // persistent storage protects explicit downloads from eviction
    syncOfflineUI(); syncTopBtn();
  }
  async function requestPersist() {
    try { if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (e) {}
  }

  // Keep existing explicit downloads discoverable when an album gets a corrected display title.
  const savedKey = ai => ALB[ai] ? archiveTitle(ALB[ai]) : String(ai);
  const loadSavedList = () => new Set(load('offline') || []);
  function markSaved(ai, on) { const s = loadSavedList(); on ? s.add(savedKey(ai)) : s.delete(savedKey(ai)); save('offline', [...s]); }
  async function albumSavedState(ai) {
    const urls = albumUrls(ai), c = await openC(AUDIO_SAVED);
    let done = 0; for (const u of urls) if (await c.match(u, { ignoreVary: true })) done++;
    return { total: urls.length, done };
  }
  async function downloadAlbum(ai) {
    if (!offlineOK || dlState[ai]?.active) return;
    const urls = albumUrls(ai);
    const saved = await openC(AUDIO_SAVED);
    const abort = new AbortController();
    const st = dlState[ai] = { total: urls.length, done: 0, active: true, abort };
    const need = [];
    for (const u of urls) { if (await saved.match(u, { ignoreVary: true })) st.done++; else need.push(u); }   // dedup: already saved
    syncTopBtn();
    // cover stays on R2 (no proxy); it's only for display, so an opaque no-cors copy is fine
    const cover = ALB[ai].cover_url;
    if (cover) { try { const cr = await fetch(cover, { mode: 'no-cors', signal: abort.signal }); if (cr) await saved.put(cover, cr.clone()); } catch (e) {} }
    let idx = 0;
    const worker = async () => {
      while (idx < need.length && st.active) {
        const u = need[idx++];
        let ok = false;
        try {
          const res = await fetch(u, { mode: 'cors', signal: abort.signal, cache: 'no-store' });
          if (res && res.ok) { await saved.put(u, res.clone()); ok = true; }
        } catch (e) { if (abort.signal.aborted) return; }   // failed track → skip, keep going
        if (ok) { st.done++; syncTopBtn(); }                 // only real saves count toward progress
      }
    };
    await Promise.all(Array.from({ length: DL_CONC }, worker));
    st.active = false;
    refreshAudioCacheIndex(true);
    // completion reflects ACTUAL cache state, so a partial/failed run never claims "downloaded"
    const s = await albumSavedState(ai);
    const complete = s.total > 0 && s.done >= s.total;
    markSaved(ai, complete);
    if (abort.signal.aborted) delete dlState[ai];
    syncTopBtn(); updateStorageInfo();
    if (complete && !abort.signal.aborted) maybeOfferInstall();   // nudge to install after a full download
  }
  function cancelDownload(ai) { const st = dlState[ai]; if (st) { st.active = false; st.abort.abort(); delete dlState[ai]; } syncTopBtn(); }
  async function removeAlbum(ai) {
    const saved = await openC(AUDIO_SAVED);
    for (const u of albumUrls(ai)) await saved.delete(u, { ignoreVary: true });
    if (ALB[ai].cover_url) await saved.delete(ALB[ai].cover_url, { ignoreVary: true });
    markSaved(ai, false); delete dlState[ai];
    refreshAudioCacheIndex(true);
    syncTopBtn(); updateStorageInfo();
  }
  async function updateStorageInfo() {
    const el = $('#set-storage'); if (!el) return;
    try {
      const n = loadSavedList().size;
      const est = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
      const mb = est?.usage ? Math.round(est.usage / 1048576) : null;
      el.textContent = n ? `${n} album${n > 1 ? 's' : ''} saved${mb != null ? ' · ~' + mb + ' MB on device' : ''}` : 'No albums saved offline';
      const clr = $('#set-clear'); if (clr) clr.hidden = !n;
    } catch (e) {}
  }
  async function clearAllDownloads() {
    // Cache handles held by an active download remain usable after caches.delete(). Abort first so
    // a "clear" cannot be followed by a worker quietly putting tracks back into the fresh cache.
    Object.keys(dlState).forEach(ai => cancelDownload(+ai));
    try { await caches.delete(AUDIO_SAVED); } catch (e) {}
    save('offline', []);
    refreshAudioCacheIndex(true);
    syncTopBtn(); updateStorageInfo();
  }
  function syncOfflineUI() {
    const note = $('#set-offline-note');
    if (note) {
      if (navigator.onLine === false) { note.textContent = 'Offline — saved and cached tracks still play.'; note.hidden = false; }
      else { note.textContent = "Offline saving isn't set up yet."; note.hidden = offlineOK !== false; }
    }
    updateStorageInfo();
  }

  /* ── Install (Add to Home Screen) — PHONE / TABLET ──────────────────────────────────────────────
     Skips desktop and anything already installed. Android/Chromium gives a real prompt; iOS
     has no programmatic install, so we show the Share → Add to Home Screen steps instead. */
  let deferredInstall = null, installOffered = false;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; syncInstallRow(); });
  window.addEventListener('appinstalled', () => { save('installDone', true); hideInstall(); syncInstallRow(); });
  const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = () => /iPhone|iPod|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function installEligible() {
    if (isStandalone() || load('installDone')) return false;
    if (!matchMedia('(pointer: coarse)').matches || !matchMedia('(hover: none)').matches) return false;   // has a mouse → desktop
    if (isIOS()) return true;
    const m = navigator.userAgentData ? navigator.userAgentData.mobile : undefined;
    if (m === true) return true;
    if (m === false) return false;                     // Chromium says tablet/desktop
    return Math.min(screen.width, screen.height) <= 500;
  }
  const canInstall = () => installEligible() && (deferredInstall || isIOS());
  function showInstall() {
    const n = $('#install-nudge'); if (!n) return;
    if (isIOS() && !deferredInstall) {
      $('#in-title').textContent = 'Add to Home Screen';
      $('#in-sub').textContent = 'Tap Share, then “Add to Home Screen”. On newer iOS, leave “Open as Web App” on. The installed app has its own offline library, so download albums there after installing.';
      $('#in-go').hidden = true;                       // iOS: no button, just the steps
    } else {
      $('#in-title').textContent = 'Install the app';
      $('#in-sub').textContent = 'Add 葉月ゆら to your home screen. Install before downloading so your offline library lives with the app.';
      $('#in-go').hidden = false;
    }
    n.hidden = false;
  }
  function hideInstall() { const n = $('#install-nudge'); if (n) n.hidden = true; }
  function syncInstallRow() { const row = $('#set-install'); if (row) row.hidden = !canInstall(); }
  async function doInstall() {
    if (deferredInstall) { deferredInstall.prompt(); try { await deferredInstall.userChoice; } catch (e) {} deferredInstall = null; hideInstall(); syncInstallRow(); }
    else if (isIOS()) showInstall();                   // iOS steps
  }
  function maybeOfferInstall() {                        // called once a download finishes
    // iOS Home Screen apps have isolated storage, so prompting immediately after a browser download
    // would wrongly suggest that the completed offline library transfers into the installed app.
    if (isIOS() || installOffered || load('installDismissed') || !canInstall()) return;
    installOffered = true; showInstall();
  }
  $('#in-go')?.addEventListener('click', doInstall);
  $('#in-dismiss')?.addEventListener('click', () => { save('installDismissed', true); hideInstall(); });
  $('#set-install')?.addEventListener('click', () => { const p = $('#settings-pop'); if (p) p.hidden = true; doInstall(); });

  /* ── Boot ──────────────────────────────────────── */
  renderSkeleton();
  try { localStorage.removeItem(LS + ':gesture-log'); } catch (e) {}   // leftover from the (removed) gesture diagnostics
  // Visible build id (stamped at deploy) — lets anyone confirm the running deploy in Settings.
  { const verEl = document.getElementById('set-ver'); if (verEl) verEl.textContent = 'build ' + (/^\d+$/.test(APP_BUILD) ? APP_BUILD.slice(-5) : 'dev'); }
  // CMS-managed album notes (optional) → shown on the album page in place of the track count
  let NOTES = {};
  fetch('/assets/catalogs/album-notes.json')
    .then(r => (r.ok ? r.json() : {}))
    .then(n => { NOTES = n || {}; if (view === 'album' && openAlbum >= 0) openAlbumView(openAlbum); })
    .catch(() => {});

  // Per-track lyrics (optional) → shown in the now-playing lyrics view. Loaded LAZILY, one album at a
  // time: the full set is multiple MB, so instead of fetching it all on page load we fetch a tiny index
  // (album title → shard id) once, then each album's lyrics shard only when a track from it first
  // plays / its lyrics are viewed. Both are memoized. Shards keyed album title → track number, each
  // language an attributed block { lines, by, kind, src }. See scripts/lyrics/SCHEMA.md.
  let LYRICS = {};                 // album title → { track → block }, filled on demand ({} = known-empty)
  let lyricsIndex = null;          // { album title → shard id } once loaded
  let lyricsIndexP = null;         // in-flight index fetch (memoized)
  const lyricsAlbumP = {};         // in-flight per-album fetches (memoized), title → Promise
  function loadLyricsIndex() {
    if (lyricsIndexP) return lyricsIndexP;
    lyricsIndexP = fetch('/assets/catalogs/lyrics/index.json')
      .then(r => (r.ok ? r.json() : {})).then(n => (lyricsIndex = n || {})).catch(() => (lyricsIndex = {}));
    return lyricsIndexP;
  }
  function ensureAlbumLyrics(title) {
    if (!title || LYRICS[title] || lyricsAlbumP[title]) return;   // loaded or already fetching
    lyricsAlbumP[title] = loadLyricsIndex().then(() => {
      const id = lyricsIndex && lyricsIndex[title];
      if (!id) { LYRICS[title] = {}; return; }                    // album has no lyrics → mark empty, no fetch
      return fetch('/assets/catalogs/lyrics/' + id + '.json')
        .then(r => (r.ok ? r.json() : {}))
        .then(block => { LYRICS[title] = block || {}; renderLyrics(); })
        .catch(() => { LYRICS[title] = LYRICS[title] || {}; delete lyricsAlbumP[title]; });
    });
  }

  fetch(CATALOG).then(r => r.json()).then(data => {
    ALB = data.albums || [];
    slugToIdx = Object.create(null);
    ALB.forEach((a, i) => { if (a.share_slug) slugToIdx[a.share_slug] = i; });
    const s = data.stats || {};
    const tracks = s.tracks != null ? s.tracks : data.track_count;
    const vocal  = s.vocal_tracks, mins = s.vocal_minutes;
    let txt = tracks + ' tracks';
    if (vocal != null) txt += ' · ' + vocal + ' non-instrumental';
    if (mins  != null) txt += ' · ' + mins.toLocaleString() + ' min';
    statLine.textContent = txt;
    if (s.calculated_at) {
      const info = $('#stat-info'), tip = $('#stat-tip');
      tip.textContent = 'Last calculated ' + fmtDate(s.calculated_at);
      info.title = 'Last calculated ' + fmtDate(s.calculated_at);
      info.hidden = false;
    }
    buildFilters();
    controls.hidden = false;
    restoreSettings();
    renderShelf();
    restoreNowPlaying();
    applyRoute();
    // warm the tiny lyrics index during idle so the first lyrics view has no lookup latency
    const warm = () => loadLyricsIndex();
    if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 4000 }); else setTimeout(warm, 2500);
    probeOffline();   // check whether R2 media is CORS-readable → enables offline downloads
    updateStorageInfo();
  }).catch(() => { statLine.textContent = 'failed to load catalog'; shelf.innerHTML = '<p class="empty">failed to load.</p>'; });

  function restoreSettings() {
    const s = load('settings'); if (!s) return;
    if (typeof s.vol === 'number') { volSlider.value = s.vol; applyVol(s.vol); }
    if (s.muted) { audio.muted = true; npBar.classList.add('muted'); }
    excludeInst = !!s.excludeInst; syncInstBtn();
    loopMode = s.loopMode|0; syncLoopBtn();
    // shuffle flag is restored together with the saved queue below
    shuffle = !!s.shuffle; syncShuffleBtn();
  }
  function restoreNowPlaying() {
    const np = load('np'); if (!np || !np.q || !np.q.length) return;
    const savedCurrent = np.q[np.qi|0];
    const resolveSaved = item => {
      // v1 used [album index, track index]; retain it only as a migration path.
      if (Array.isArray(item) && typeof item[0] === 'number') {
        const [ai, ti] = item;
        return ALB[ai] && ALB[ai].tracks[ti] ? { ai, ti, inst: !!ALB[ai].tracks[ti].instrumental } : null;
      }
      if (!Array.isArray(item)) return null;
      const [slug, trackNo] = item;
      const ai = slugToIdx[slug] != null ? slugToIdx[slug] : ALB.findIndex(a => a.title === slug || a.archive_title === slug);
      if (ai < 0) return null;
      const ti = ALB[ai].tracks.findIndex((t, i) => String(t.track || i) === String(trackNo));
      return ti >= 0 ? { ai, ti, inst: !!ALB[ai].tracks[ti].instrumental } : null;
    };
    queue = np.q.map(resolveSaved).filter(x => x && !(excludeInst && x.inst));
    if (!queue.length) return;
    const wanted = resolveSaved(savedCurrent);
    qi = wanted ? Math.max(0, queue.findIndex(x => keyOf(x) === keyOf(wanted))) : Math.min(Math.max(np.qi|0, 0), queue.length - 1);
    shuffle = !!np.sh; syncShuffleBtn();
    // The saved source preserves user reorders/removals plus unseen future albums. Old sessions did
    // not have it, so their visible queue remains a safe (albeit finite) migration fallback.
    const savedStream = Array.isArray(np.src) ? np.src.map(resolveSaved).filter(x => x && !(excludeInst && x.inst)) : [];
    stream = savedStream.length ? savedStream : queue.slice();
    const restoredOffset = Array.isArray(np.src)
      ? np.src.slice(0, Math.max(np.ss|0, 0)).map(resolveSaved).filter(x => x && !(excludeInst && x.inst)).length : 0;
    streamStart = Math.min(restoredOffset, Math.max(0, stream.length - queue.length));
    loadCurrent(false, wanted && !(excludeInst && wanted.inst) ? np.t || 0 : 0);   // restore paused at saved position; user taps play to resume
  }

  /* ── Shelf rendering ───────────────────────────── */
  let sortMode = 'new', filter = '', yearFilter = '', genreFilter = '', releaseType = 'albums';
  // A single 4-digit year for filtering. Most albums have a plain year, but a few compilations carry
  // a range (e.g. "2006–2011") — collapse those to their release-date year so the grid stays single-year.
  const yearOf = a => (String(a.date || a.year || '').match(/\d{4}/) || [''])[0];
  const albGenres = a => a.genres || [];                    // album-level top-level genres
  const trkHasGenre = t => !genreFilter || (t.genres||[]).includes(genreFilter);
  function buildFilters() {
    // Year — a compact trigger showing "All" or the selected year. Clicking it reveals a slider
    // below (0 = All, then every year oldest → newest); the X button resets to All.
    const ygrid = $('#year-grid');
    if (ygrid) {
      const years = [...new Set(ALB.map(yearOf).filter(Boolean))].sort((a, b) => a - b);
      const yearAt = v => (v > 0 && years[v - 1]) || '';
      ygrid.innerHTML = `
        <div class="year-control">
          <button type="button" class="year-trigger" aria-expanded="false" aria-controls="year-slider" aria-label="Filter by year">
            <span class="year-trigger-label">All</span>
            <svg class="year-trigger-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
          </button>
          <button type="button" class="year-clear" aria-label="Clear year filter" title="Show all years" hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
          </button>
        </div>
        <div class="year-slider" id="year-slider" hidden>
          <input type="range" class="year-range" id="year-range" min="0" max="${years.length}" step="1" value="0" aria-label="Year" />
          <div class="year-range-ends"><span>All</span><span>${years.length ? years[years.length - 1] : ''}</span></div>
        </div>`;
      const trigger = ygrid.querySelector('.year-trigger');
      const label = ygrid.querySelector('.year-trigger-label');
      const clearBtn = ygrid.querySelector('.year-clear');
      const sliderWrap = ygrid.querySelector('.year-slider');
      const range = ygrid.querySelector('.year-range');
      function syncYearUI() {
        const y = yearAt(Number(range.value));
        label.textContent = y || 'All';
        trigger.classList.toggle('has-value', !!y);
        clearBtn.hidden = !y;
        range.setAttribute('aria-valuetext', y || 'All');
      }
      function applyYear(v) {
        range.value = String(v);
        yearFilter = yearAt(v);
        syncYearUI();
        updateFilterBadge();
        renderShelf();
      }
      trigger.addEventListener('click', e => {
        e.stopPropagation();
        const open = sliderWrap.hidden;
        sliderWrap.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
      });
      range.addEventListener('input', () => applyYear(Number(range.value)));
      clearBtn.addEventListener('click', e => {
        e.stopPropagation();
        applyYear(0);
        sliderWrap.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
      });
      sliderWrap.addEventListener('click', e => e.stopPropagation());
      syncYearUI();
    }

    const gsel = $('#genre-filter');
    if (gsel) {
      const freq = {};                                       // count by album presence
      ALB.forEach(a => albGenres(a).forEach(g => { freq[g] = (freq[g]||0) + 1; }));
      const genres = Object.keys(freq).sort((a, b) => freq[b] - freq[a]);
      gsel.insertAdjacentHTML('beforeend', genres.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join(''));
      gsel.addEventListener('change', () => { genreFilter = gsel.value; updateFilterBadge(); if (view === 'album') openAlbumView(openAlbum); renderShelf(); });
    }

    const fbtn = $('#filter-btn'), fpop = $('#filter-pop');
    fbtn?.addEventListener('click', e => {
      e.stopPropagation(); const open = fpop.hidden; fpop.hidden = !open; fbtn.setAttribute('aria-expanded', String(open));
      if (open) {   // opening the filter → close the sort dropdown so only one shows at a time
        const sp = document.getElementById('sort-pop'), sb = document.getElementById('sort-btn');
        if (sp) sp.classList.remove('open'); if (sb) sb.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('click', e => { if (fpop && !fpop.hidden && !e.target.closest('.filter-wrap')) { fpop.hidden = true; fbtn.setAttribute('aria-expanded', 'false'); } });
  }
  function updateFilterBadge() {
    const b = $('#filter-badge'), fbtn = $('#filter-btn');
    const active = !!(yearFilter || genreFilter);
    if (b) b.hidden = !active;            // small accent dot on the FAB
    fbtn?.classList.toggle('active', active);
  }
  function sortedIndices() {
    let idx = ALB.map((_, i) => i);
    idx = idx.filter(i => (ALB[i].release_types || ['albums']).includes(releaseType));
    if (yearFilter) idx = idx.filter(i => yearOf(ALB[i]) === yearFilter);
    if (genreFilter) idx = idx.filter(i => albGenres(ALB[i]).includes(genreFilter));
    if (filter) {
      const f = filter.toLowerCase();
      idx = idx.filter(i => {
        const a = ALB[i];
        if (a.title.toLowerCase().includes(f)) return true;
        return (a.tracks || []).some(t => t.title.toLowerCase().includes(f));
      });
    }
    idx.sort((x, y) => {
      const a = ALB[x], b = ALB[y];
      if (sortMode === 'az') return a.title.localeCompare(b.title);
      const da = a.date || a.year, db = b.date || b.year;
      return sortMode === 'old' ? (da < db ? -1 : 1) : (da > db ? -1 : 1);
    });
    return idx;
  }

  function renderSkeleton(n = 18) {
    shelf.innerHTML = Array.from({length:n}, () => `
      <div class="alb-card skel" aria-hidden="true">
        <div class="alb-cover sk"></div>
        <p class="alb-title sk-line"></p>
        <p class="alb-sub sk-line short"></p>
      </div>`).join('');
  }

  function renderShelf() {
    const idx = sortedIndices();
    shelf.innerHTML = idx.map((i, pos) => {
      const a = ALB[i];
      // Above-the-fold covers must not be lazy — the LCP element lives here. Eager-load the
      // first rows and prioritise the very first so the LCP image starts fetching immediately.
      const eager = pos < 8;
      return `<button class="alb-card" data-ai="${i}">
        <div class="alb-cover sk">
          <img src="${esc(a.cover_url)}" alt="" draggable="false" loading="${eager ? 'eager' : 'lazy'}" fetchpriority="${pos < 4 ? 'high' : 'auto'}" decoding="async" width="300" height="300"
               onload="this.classList.add('loaded')" onerror="this.style.visibility='hidden'"/>
          <span class="alb-play"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span>
        </div>
        <p class="alb-title">${esc(a.title)}</p>
        <p class="alb-sub">${esc(a.year)}${a.source_release ? ' · ' + esc(a.source_release) : ' · ' + (a.tracks||[]).length + ' tracks'}</p>
      </button>`;
    }).join('');
    if (!idx.length) shelf.innerHTML = '<p class="empty">No matches.</p>';
    requestAnimationFrame(syncShelfTitleHeights);
  }

  /* Keep metadata aligned without reserving two lines in rows where every title fits on one.
     Grid items cannot share an intrinsic inner-row height, so group the rendered cards by their
     physical row and apply that row's tallest clamped title height to its neighbours. */
  function syncShelfTitleHeights() {
    const cards = Array.from(shelf.querySelectorAll('.alb-card:not(.skel)'));
    const rows = new Map();
    cards.forEach(card => { const title = card.querySelector('.alb-title'); if (title) title.style.minHeight = ''; });
    cards.forEach(card => {
      const title = card.querySelector('.alb-title');
      if (!title) return;
      const row = Math.round(card.offsetTop);
      if (!rows.has(row)) rows.set(row, []);
      rows.get(row).push(title);
    });
    rows.forEach(titles => {
      const height = Math.max(...titles.map(title => title.getBoundingClientRect().height));
      titles.forEach(title => { title.style.minHeight = `${height}px`; });
    });
  }

  let shelfResizeFrame = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(shelfResizeFrame);
    shelfResizeFrame = requestAnimationFrame(syncShelfTitleHeights);
  });

  shelf.addEventListener('click', e => {
    const card = e.target.closest('.alb-card');
    if (!card) return;
    const album = ALB[+card.dataset.ai];
    if (album.card_mode === 'track') { playAlbumFrom(+card.dataset.ai, 0, false, true); return; }
    if (e.target.closest('.alb-play')) { playAlbumFrom(+card.dataset.ai, 0, false, true); return; }
    openAlbumView(+card.dataset.ai);
  });

  /* ── Release type tabs ─────────────────────────── */
  const releaseTabs = Array.from(document.querySelectorAll('.release-tab'));
  function selectReleaseType(next, focusTab) {
    if (!['albums', 'others'].includes(next)) return;
    releaseType = next;
    releaseTabs.forEach(tab => {
      const selected = tab.dataset.releaseType === next;
      tab.classList.toggle('active', selected);
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected && focusTab) tab.focus();
    });
    renderShelf();
  }
  releaseTabs.forEach((tab, index) => {
    tab.addEventListener('click', () => selectReleaseType(tab.dataset.releaseType, false));
    tab.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      let next = index;
      if (e.key === 'ArrowLeft') next = (index - 1 + releaseTabs.length) % releaseTabs.length;
      if (e.key === 'ArrowRight') next = (index + 1) % releaseTabs.length;
      if (e.key === 'Home') next = 0;
      if (e.key === 'End') next = releaseTabs.length - 1;
      selectReleaseType(releaseTabs[next].dataset.releaseType, true);
    });
  });

  /* ── Sort + search ─────────────────────────────── */
  document.querySelectorAll('.seg-btn').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.seg-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active'); sortMode = b.dataset.sort; renderShelf();
  }));
  let st;
  const searchClear = $('#search-clear');
  const syncClear = () => { if (searchClear) searchClear.hidden = !searchEl.value; };
  searchEl.addEventListener('input', () => { syncClear(); clearTimeout(st); st = setTimeout(() => { filter = searchEl.value.trim(); renderShelf(); }, 120); });
  searchClear?.addEventListener('click', () => {
    searchEl.value = ''; filter = ''; syncClear(); renderShelf(); searchEl.focus();
  });

  /* ── Album view ────────────────────────────────── */
  function openAlbumView(ai) {
    if (view === 'shelf') shelfScroll = window.scrollY;   // remember for restore
    openAlbum = ai; view = 'album';
    const a = ALB[ai];
    writeRoute(true);
    const shown = (a.tracks||[]).map((t, ti) => ({ t, ti })).filter(({ t }) => trkHasGenre(t));
    const secs = shown.reduce((n, { t }) => n + (t.dur||0), 0);
    albumHead.innerHTML = `
      <div class="ah-cover sk"><img src="${esc(a.cover_url)}" alt="" decoding="async" onload="this.classList.add('loaded')" onerror="this.style.visibility='hidden'"/></div>
      <div class="ah-info">
        <span class="ah-year">${esc(fmtDate(a.date || a.year))}</span>
        <h2 class="ah-title">${esc(a.title)}<button class="copy-inline" data-copy="album" type="button" aria-label="Copy album name" title="Copy album name">${COPY_SVG}</button></h2>
        ${ NOTES[archiveTitle(a)]
            ? `<div class="ah-note">${NOTES[archiveTitle(a)]}</div>`
            : `<p class="ah-count">${shown.length} tracks${secs ? ' · ' + fmtLong(secs) : ''}${genreFilter ? ' · ' + esc(genreFilter) : ''}</p>` }
        <div class="ah-actions">
          <button class="btn-ext btn-ext-play" id="play-all"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg> Play</button>
          <button class="btn-ext" id="shuffle-all"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 3h5v5M21 3l-7 7M4 20l7-7M16 21h5v-5M4 4l16 16"/></svg> Shuffle</button>
          ${buyLink(a)}
        </div>
      </div>`;
    trackList.innerHTML = shown.map(({ t, ti }) => `
      <li class="trk${t.instrumental ? ' is-inst' : ''}" data-ai="${ai}" data-ti="${ti}">
        <span class="trk-slot">
          <span class="trk-num">${esc(t.track)}</span>
          <span class="trk-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span>
        </span>
        <span class="trk-title">${esc(disp(t))}${t.instrumental ? '<em class="inst">INST</em>' : ''}</span>
        <button class="copy-inline trk-copy" data-copy="track" type="button" aria-label="Copy track name" title="Copy track name">${COPY_SVG}</button>
        ${t.dur ? `<span class="trk-dur">${fmt(t.dur)}</span>` : '<span class="trk-dur"></span>'}
      </li>`).join('');
    shelf.hidden = true; document.querySelector('#yura-hero').hidden = true;
    document.querySelector('#home-btn').hidden = true;
    albumView.hidden = false;
    // jump instantly — behavior:'instant' overrides html{scroll-behavior:smooth}, which would
    // otherwise animate up from wherever the (much taller) shelf was scrolled to.
    window.scrollTo({ top: 0, behavior: 'instant' });
    highlightPlaying();
    syncTopBtn();   // top-right button becomes the album's download control
  }

  function backToShelf() {
    view = 'shelf'; openAlbum = -1; writeRoute(true);
    albumView.hidden = true; shelf.hidden = false; document.querySelector('#yura-hero').hidden = false;
    document.querySelector('#home-btn').hidden = false;
    window.scrollTo({ top: shelfScroll, behavior: 'instant' });   // restore shelf position instantly
    syncTopBtn();   // back to Settings
  }
  $('#back-btn').addEventListener('click', backToShelf);

  albumView.addEventListener('click', e => {
    if (e.target.closest('.ah-buy')) return;   // let the buy link navigate
    const li = e.target.closest('.trk');
    if (li && excludeInst && ALB[+li.dataset.ai].tracks[+li.dataset.ti].instrumental) { toast('Instrumental tracks are excluded'); return; }
    if (li) { playAlbumFrom(+li.dataset.ai, +li.dataset.ti, false, true); return; }
    if (e.target.closest('#play-all')) playAlbumFrom(openAlbum, 0, false, true);
    if (e.target.closest('#shuffle-all')) playAlbumFrom(openAlbum, 0, true, true);
  });

  /* ── Queue + playback ──────────────────────────── */
  function shuf(arr) { for (let i=arr.length-1;i>0;i--){const j=(Math.random()*(i+1))|0;[arr[i],arr[j]]=[arr[j],arr[i]];} return arr; }
  function buildQueue(ai, respectFilter) {
    let q = (ALB[ai].tracks||[]).map((t, ti) => ({ ai, ti, inst: !!t.instrumental }));
    if (genreFilter) q = q.filter(x => (ALB[ai].tracks[x.ti].genres||[]).includes(genreFilter));
    if (excludeInst) q = q.filter(x => !x.inst);
    return q;
  }
  // The whole discography as one flat track list, in the current sort/filter order — the backing
  // list a queue slides over so playback continues seamlessly past the end of an album.
  function eligibleStream() {
    const s = [];
    sortedIndices().forEach(ai => buildQueue(ai, true).forEach(x => s.push(x)));
    return s;
  }
  // Create an editable session queue from a source playlist. Only the current album (or a bounded
  // shuffled batch) is materialized initially; later albums are appended deliberately at the queue
  // boundary. This avoids rendering a thousand-track queue while keeping user reorders/removals
  // authoritative instead of re-deriving them from the catalogue.
  function setWindow(full, startIdx, withHistory) {
    stream = full.slice();
    if (!stream.length) { queue = []; qi = -1; streamStart = 0; return; }
    const s = Math.max(0, Math.min(startIdx, full.length - 1));
    let from = s;
    if (withHistory && full[s]) {
      const ai = full[s].ai;
      while (from > 0 && full[from - 1] && full[from - 1].ai === ai) from--;
    }
    streamStart = from; qi = s - from;
    let end = s + 1;
    if (shuffle) end = Math.min(stream.length, end + Q_AHEAD);
    else while (end < stream.length && stream[end].ai === full[s].ai) end++;
    queue = stream.slice(from, end);
  }
  // Add the next album as the listener reaches the end of the materialized queue. In shuffle mode
  // albums have no contiguous boundary, so append a modest batch instead.
  function appendFromStream() {
    const at = streamStart + queue.length;
    if (!stream.length || at >= stream.length) return false;
    let end = at + 1;
    if (shuffle) end = Math.min(stream.length, at + Q_AHEAD);
    else while (end < stream.length && stream[end].ai === stream[at].ai) end++;
    queue.push(...stream.slice(at, end));
    return end > at;
  }
  // Keep recent playable history bounded without ever changing the upcoming queue or source cursor.
  function reconcileWindow() {
    if (qi >= queue.length) qi = queue.length - 1;
    if (qi > Q_BEHIND) { const n = qi - Q_BEHIND; queue.splice(0, n); streamStart += n; qi -= n; }
  }
  const keyOf = x => x.ai + '.' + x.ti;

  function playAlbumFrom(ai, ti, shuffled, respectFilter) {
    shuffle = !!shuffled;
    const track = (ALB[ai] && ALB[ai].tracks[ti]) ? { ai, ti, inst: !!ALB[ai].tracks[ti].instrumental } : null;
    if (shuffle) {                                   // shuffle button on an album → that album, shuffled
      let q = buildQueue(ai, respectFilter);
      shuf(q);
      if (track && !(excludeInst && track.inst)) { const k = q.findIndex(x => x.ti === ti); if (k > 0) { q.splice(k, 1); q.unshift(track); } else if (k < 0) q.unshift(track); }
      setWindow(q, 0);
    } else {
      // dot/album-loop mode → confine the queue to THIS album; otherwise the whole discography
      // in sort order from here. Either way keep the album's earlier tracks as history.
      const s = (loopMode === 1)
        ? buildQueue(ai, respectFilter)
        : eligibleStream();
      let idx = s.findIndex(x => x.ai === ai && x.ti === ti);
      if (idx < 0 && track && !(excludeInst && track.inst)) { let ins = s.findIndex(y => y.ai === ai); if (ins < 0) ins = 0; s.splice(ins, 0, track); idx = ins; }
      if (idx < 0) idx = s.findIndex(x => x.ai === ai);
      setWindow(idx < 0 ? [] : s, idx, true);
    }
    syncShuffleBtn();
    loadCurrent(true);
  }

  // Turning instrumentals off drops them from the live window/stream too; if the current track was
  // an instrumental, resume at the nearest surviving track.
  function pruneInstFromQueue() {
    if (!excludeInst || !queue.length) return;
    const cur = queue[qi];
    let target = cur;
    if (cur && cur.inst) {
      target = null;
      for (let j = qi + 1; j < queue.length; j++) if (!queue[j].inst) { target = queue[j]; break; }
      if (!target) for (let j = qi - 1; j >= 0; j--) if (!queue[j].inst) { target = queue[j]; break; }
    }
    const s = stream.filter(x => !x.inst);
    let idx = target ? s.findIndex(x => keyOf(x) === keyOf(target)) : -1;
    setWindow(s, idx < 0 ? 0 : idx);
    if (cur && !cur.inst) { renderQueue(); saveNowPlaying(); } else loadCurrent(wantPlay);
  }

  function shuffleAll() {
    const s = eligibleStream(); if (!s.length) return;
    shuf(s); shuffle = true; syncShuffleBtn();
    setWindow(s, 0);
    loadCurrent(true);
  }

  let scrobbleMeta = null;
  let curDur = 0;          // catalog duration of the current track (authoritative when audio.duration is flaky)
  let endHandled = false;  // a track advances exactly once (native 'ended' OR our fallback)
  let playAttempt = null, playAttemptTimer = null, playRetry = null, playFailures = 0, playGeneration = 0, stallRecoveries = 0, lastReloadAt = 0;
  let fatalRetried = false;  // one same-track repair is allowed before a fatal error skips the track
  let sourceLoading = false;    // suppress terminal events emitted by the source being replaced
  let playbackState = 'idle'; // idle | loading | buffering | playing | paused | interrupted | blocked | failed
  let interrupted = false;
  function clearPlayRetry() { if (playRetry) { clearTimeout(playRetry); playRetry = null; } }
  function clearPlayAttemptTimer() { if (playAttemptTimer) { clearTimeout(playAttemptTimer); playAttemptTimer = null; } }
  // Local, bounded diagnostics: never include URLs, titles, credentials, or API responses.
  // (No UI exports it — a maintainer can read the persisted 'playback-log' key from devtools.)
  const playbackLog = [];
  function recordPlayback(event) {
    playbackLog.push({ at: new Date().toISOString(), event, state: playbackState,
      generation: playGeneration, position: Math.round(audio.currentTime || 0),
      paused: audio.paused, ended: audio.ended, ready: audio.readyState, network: audio.networkState,
      error: audio.error?.code || 0, hidden: document.hidden, online: navigator.onLine,
      session: navigator.audioSession?.state || 'unsupported', offline: offlineOK, wantPlay });
    if (playbackLog.length > 100) playbackLog.shift();
    if (['error', 'interrupted', 'failed', 'pagehide', 'interrupt-resume', 'background-hold', 'hold-retry'].includes(event)) save('playback-log', playbackLog);
  }
  /* Hidden maintainer controls on the build stamp in Settings:
     - 5 quick taps toggle the next-UI preview boolean (localStorage 'yura-next-ui') and reload
       the same /yura/ URL. Off by default, so regular visitors stay on the classic UI.
     - Long-press (~900ms) or Shift+click downloads the internal playback log. */
  {
    const ver = document.getElementById('set-ver');
    const UI_KEY = 'yura-next-ui';
    let taps = 0, tapT = 0, holdT = null, held = false;
    function exportPlaybackReport() {
      recordPlayback('report');
      const report = { version: 'playback-recovery-3', browser: navigator.userAgent,
        standalone: window.matchMedia('(display-mode: standalone)').matches || !!navigator.standalone,
        events: playbackLog };
      const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = 'playback-report.json';
      document.body.appendChild(link); link.click(); link.remove();
      toast('Playback report prepared');
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    ver?.addEventListener('pointerdown', () => {
      held = false;
      clearTimeout(holdT);
      holdT = setTimeout(() => { held = true; taps = 0; exportPlaybackReport(); }, 900);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev =>
      ver?.addEventListener(ev, () => clearTimeout(holdT)));
    ver?.addEventListener('click', (e) => {
      if (held) { held = false; return; }
      if (e.shiftKey) { taps = 0; exportPlaybackReport(); return; }
      const now = Date.now();
      taps = (now - tapT < 1200) ? taps + 1 : 1;
      tapT = now;
      if (taps < 5) return;
      taps = 0;
      let next = true;
      try {
        next = localStorage.getItem(UI_KEY) !== '1';
        localStorage.setItem(UI_KEY, next ? '1' : '0');
      } catch (err) {}
      toast(next ? 'Switching to new UI…' : 'Switching to classic UI…');
      setTimeout(() => location.reload(), 350);
    });
  }
  window.addEventListener('pagehide', () => { recordPlayback('pagehide'); saveNowPlaying(); });
  function cancelPlayAttempt() {
    playGeneration++; playAttempt = null; clearPlayRetry(); clearPlayAttemptTimer();
  }
  function markInterrupted() {
    if (!wantPlay || audio.ended || sourceLoading) return;
    interrupted = true; cancelPlayAttempt(); setPlaybackState('interrupted'); saveNowPlaying();
    scheduleInterruptResume();
  }
  /* Chrome/Android exposes no audio-focus API (navigator.audioSession is Safari-only), so a
     lost-focus pause — notification beep, assistant, Bluetooth hiccup — used to latch until the
     app was foregrounded. Recover at most once per interruption streak, after a delay long enough
     not to fight a deliberately busy channel (an active call, another media app in use): the
     attempt is "spent" until playback actually recovers or the user returns to the app, so a
     persistent interruption (a call) is never fought in a loop. */
  let interruptResumeTimer = null, interruptResumeSpent = false;
  function clearInterruptResume() { if (interruptResumeTimer) { clearTimeout(interruptResumeTimer); interruptResumeTimer = null; } }
  // After a background hold, quietly re-attempt the same track a couple of times so a transient
  // background source-selection failure can clear without making the user reopen the app.
  let holdRetryTimer = null, holdRetries = 0;
  function clearHoldRetry() { if (holdRetryTimer) { clearTimeout(holdRetryTimer); holdRetryTimer = null; } }
  function scheduleInterruptResume() {
    if (interruptResumeTimer || interruptResumeSpent) return;
    interruptResumeTimer = setTimeout(() => {
      interruptResumeTimer = null;
      if (!interrupted || !wantPlay || audio.ended || audio.error || sourceLoading || !audio.src) return;
      if (navigator.audioSession && navigator.audioSession.state === 'interrupted') return;   // Safari's session path owns that case
      recordPlayback('interrupt-resume');
      interruptResumeSpent = true;
      interrupted = false;
      resumePlayback(false);
    }, 3000);
  }
  function pausePlayback() {
    wantPlay = false; interrupted = false; cancelPlayAttempt(); clearInterruptResume(); clearHoldRetry();
    audio.pause(); setPlaybackState('paused'); saveNowPlaying();
  }
  // Keep the same media element and URL; repair a failed resource only when needed.
  function reloadPlayback(explicit = false) {
    const pos = audio.currentTime || 0;
    // Never pin a restart to a sub-second position (a track that barely started plays from 0 cleanly).
    if (pendingSeek == null && pos >= 1) pendingSeek = pos;
    cancelPlayAttempt(); sourceLoading = true; lastReloadAt = Date.now(); setPlaybackState('loading');
    recordPlayback('reload'); audio.load(); requestPlayback(explicit);
  }
  // Retry transient play() failures with backoff WITHOUT clearing wantPlay. In the background after
  // repeated failures, park as interrupted so foreground tryResume() owns the next attempt.
  function schedulePlayRetry() {
    clearPlayRetry();
    if (!wantPlay || navigator.onLine === false) return;
    if (playFailures < 3) {
      const delay = Math.min(1000 * Math.pow(2, playFailures++), 8000);
      playRetry = setTimeout(() => { playRetry = null; requestPlayback(); }, delay);
    } else if (document.hidden) {
      interrupted = true; setPlaybackState('interrupted');
    } else {
      setPlaybackState('failed');
      playRetry = setTimeout(() => { playRetry = null; playFailures = 0; requestPlayback(); }, 15000);
    }
  }
  function beginScrobbleCycle() {
    if (!scrobbleMeta) return;
    // Repeat-one is a new listen each time the media reaches its end. Reusing the same metadata
    // leaves Scrobbler's `scrobbled` latch set forever, which was why multi-hour loops recorded
    // only their first pass.
    scrobbleMeta = { ...scrobbleMeta, startedAt: 0 };
    if (window.Scrobbler && window.Scrobbler.enabled) window.Scrobbler.track(scrobbleMeta);
  }
  function setPlaybackState(state) {
    const changed = playbackState !== state;
    playbackState = state;
    if (changed) recordPlayback(state);
    npBar.dataset.playbackState = state;
    npBar.classList.toggle('is-buffering', state === 'loading' || state === 'buffering');
    const label = state === 'loading' || state === 'buffering' ? 'Buffering' : state === 'interrupted' ? 'Playback interrupted — tap to resume' : state === 'blocked' ? 'Playback blocked — tap to play' : state === 'failed' ? 'Playback failed — tap to retry' : state === 'playing' ? 'Pause' : 'Play';
    [npPlay, document.getElementById('np2-play')].filter(Boolean).forEach(b => { b.setAttribute('aria-label', label); b.title = label; });
    setPlayingUI(state === 'playing');
  }
  // Source changes on iOS can reject the first play() while the new media resource is still being
  // selected. A player state machine makes policy blocks visible and retries only transient failures.
  function requestPlayback(explicit = false) {
    if (!wantPlay || interrupted || !audio.src || !audio.paused || playAttempt) return;
    if (!explicit && navigator.audioSession?.state === 'interrupted') { markInterrupted(); return; }
    activateOSAudio();
    const generation = playGeneration;
    recordPlayback('play-request');
    let attempt;
    try { attempt = Promise.resolve(audio.play()); } catch (error) { attempt = Promise.reject(error); }
    playAttempt = attempt;
    // Safari can occasionally leave play() pending after an interruption or a resource hand-off.
    // A pending promise must not hold the player hostage forever; invalidate it and let the normal
    // retry policy take over. The generation check prevents an old timer touching a newer track.
    clearPlayAttemptTimer();
    playAttemptTimer = setTimeout(() => {
      if (generation !== playGeneration || playAttempt !== attempt || !wantPlay) return;
      playAttempt = null;
      if (!audio.paused) return;   // playback started — a readyState-2 buffering stretch is not a hung play()
      if (navigator.onLine === false) return;
      schedulePlayRetry();
    }, 12000);
    attempt.then(() => {
      if (generation !== playGeneration || playAttempt !== attempt) return;
      playFailures = 0; clearPlayRetry(); clearPlayAttemptTimer();
    }).catch((err) => {
      if (generation !== playGeneration || playAttempt !== attempt) return;
      clearPlayAttemptTimer();
      recordPlayback('play-rejected:' + (err?.name || 'Error'));
      if (!wantPlay || navigator.onLine === false) return;
      if (err && err.name === 'NotAllowedError') {
        wantPlay = false;
        setPlaybackState('blocked');
        toast('Playback needs a tap to continue');
        return;
      }
      schedulePlayRetry();
    }).then(() => { if (playAttempt === attempt) playAttempt = null; });
  }
  function loadCurrent(autoplay, startAt) {
    const q = queue[qi]; if (!q) { stopPlayback(); return; }
    if (excludeInst && q.inst) { pruneInstFromQueue(); return; }
    const a = ALB[q.ai], t = a.tracks[q.ti];
    curDur = t.dur || 0; endHandled = false; seeking = false;
    playGeneration++; playAttempt = null; playFailures = 0; stallRecoveries = 0; fatalRetried = false; interruptResumeSpent = false; holdRetries = 0; lastCT = -1; lastCTAt = Date.now(); clearPlayRetry(); clearPlayAttemptTimer(); clearInterruptResume(); clearHoldRetry();
    sourceLoading = true; interrupted = false;
    wantPlay = !!autoplay;
    setPlaybackState(autoplay ? 'loading' : 'paused');
    // scrobble metadata for the new track (no-op unless a Last.fm session is connected).
    // a.artist overrides the default vocalist for circle/collab releases (e.g. La Bella Luna) so
    // scrobbles match how Last.fm catalogues them and pick up the right page + cover art.
    scrobbleMeta = { artist: a.artist || ART.mediaArtist || ART.name || '', track: t.title, album: a.album || a.title, duration: t.dur || 0, startedAt: 0 };
    if (window.Scrobbler && window.Scrobbler.enabled) window.Scrobbler.track(scrobbleMeta);
    // Stream straight from R2 as a native no-cors media request (no crossOrigin → browser media
    // process, no SW stream proxy). Saved offline tracks are served from Cache Storage by the SW.
    audio.preload = 'auto';
    if (audio.crossOrigin) audio.removeAttribute('crossorigin');
    cacheFallbackDone = false;
    const initPos = (startAt && startAt > 0) ? startAt : 0;
    if (shouldUseLocalCopy(q)) {
      playCachedTrack(q, initPos, !!autoplay, false, navigator.onLine !== false);
    } else {
      applyDirectSource(t, !!autoplay);
    }
    pendingSeek = initPos > 0 ? initPos : null;
    npBar.classList.add('show');
    (npTitleIn || npTitle).textContent = disp(t) + (t.instrumental ? ' (inst)' : '');
    npMeta.textContent = a.title + ' · ' + a.year;
    npCover.querySelector('img')?.remove();
    const img = document.createElement('img'); img.src = a.cover_url; img.alt = ''; img.className = 'np-cover-img';
    npCover.prepend(img);
    // Mirror into the expanded now-playing sheet's hero (optional elements — no-op if absent).
    const heroImg = $('#np-hero-img'); if (heroImg && heroImg.src !== a.cover_url) { heroImg.classList.remove('loaded'); heroImg.src = a.cover_url; }
    const heroT = $('#np-hero-title'); if (heroT) heroT.textContent = disp(t) + (t.instrumental ? ' (inst)' : '');
    const heroA = $('#np-hero-artist'); if (heroA) heroA.textContent = a.artist || ART.name || '';
    const npFrom = $('#np-from'); if (npFrom) npFrom.textContent = a.title;
    const np2c = $('#np2-cur'); if (np2c) np2c.textContent = '0:00';
    const np2d = $('#np2-dur'); if (np2d) np2d.textContent = fmt(t.dur || 0);
    setPct(0); setBuf(0);
    document.title = DEFAULT_TITLE + ' | ' + a.title;
    applyMarquee();
    setMediaSession(a, t);
    highlightPlaying();
    renderQueue();
    ensureAlbumLyrics(archiveTitle(a));   // lazy-load this album's lyrics shard (re-renders when it arrives)
    renderLyrics();
    renderInfo();
    saveNowPlaying();
    // Keep the URL pointing at the current track so it stays shareable; replace (not push) avoids
    // history spam on auto-advance and doesn't re-fire the router.
    if (npScreen) writeRoute(false);
  }

  function stopPlayback() {
    queue = []; qi = -1; stream = []; streamStart = 0; wantPlay = false; cacheFallbackDone = false;
    sourceLoading = true; playGeneration++; srcToken++; clearPlayRetry(); clearPlayAttemptTimer(); clearInterruptResume(); clearHoldRetry(); audio.pause(); setAudioSrc(''); audio.load();
    setPlaybackState('idle'); document.title = DEFAULT_TITLE; renderQueue(); save('np', null);
  }

  /* ── Lyrics ─────────────────────────────────────────
     Render the current track's lyrics into the mobile (#np-lyrics-scroll) and web
     (#np-sheet-lyrics) views. Data is optional; absent → the existing empty-state shows.
     Language (jp/romaji/en) is shared across both floating .np-lang pills. */
  let curLang = 'jp';
  function lyricsRec() {
    const q = queue[qi]; if (!q) return null;
    const a = ALB[q.ai]; if (!a) return null;
    const t = a.tracks[q.ti]; if (!t) return null;
    const alb = LYRICS[archiveTitle(a)]; if (!alb) return null;
    // keys match the catalog's own track value ("02"); fall back to unpadded / position
    return alb[t.track] || alb[String(Number(t.track))] || alb[String(q.ti + 1)] || null;
  }
  function lyricsBody(container) {
    let b = container.querySelector('.np-lyrics-body');
    if (!b) {
      b = document.createElement('div'); b.className = 'np-lyrics-body';
      const pill = container.querySelector('.np-lang');
      if (pill) container.insertBefore(b, pill); else container.appendChild(b);
    }
    return b;
  }
  // Per-song staff, rendered under the lyrics (independent of language / lyric availability).
  // Roles come from the catalog track's structured `staff`; falls back to the raw `credit` string.
  const STAFF_ROLES = [['lyrics','Lyrics'],['music','Music'],['arrange','Arrange'],['vocals','Vocals'],['chorus','Chorus'],['remix','Remix'],['circle','Circle']];
  function curTrack() { const q = queue[qi]; if (!q) return null; const a = ALB[q.ai]; if (!a) return null; return a.tracks[q.ti] || null; }
  function creditsHTML() {
    const t = curTrack(); if (!t) return '';
    const s = t.staff;
    const rows = [];
    if (s) {
      for (const [k, label] of STAFF_ROLES) {
        if (s[k] && s[k].length) rows.push(`<div class="np-cr-row"><span class="np-cr-role">${label}</span><span class="np-cr-name">${esc(s[k].join(' · '))}</span></div>`);
      }
      if (s.notes) rows.push(`<div class="np-cr-note">${esc(s.notes)}</div>`);
    } else if (t.credit) {
      rows.push(`<div class="np-cr-note">${esc(t.credit)}</div>`);
    }
    if (!rows.length) return '';
    return `<div class="np-credits"><div class="np-cr-h">Credits</div>${rows.join('')}</div>`;
  }
  function renderInto(container) {
    if (!container) return;
    const empty = container.querySelector('.np-lyrics-empty');
    const body = lyricsBody(container);
    const rec = lyricsRec();
    const blk = rec && rec[curLang];
    if (!blk || !blk.lines || !blk.lines.length) {
      body.hidden = true; body.innerHTML = '';
      if (empty) empty.hidden = false;
    } else {
      if (empty) empty.hidden = true;
      body.hidden = false;
      const rows = blk.lines.map(l => l === '' ? '<span class="ll-gap"></span>' : `<span class="ll">${esc(l)}</span>`).join('');
      // "By: <author>" — plus "· edited by <editors>" once a proofreader/editor is credited
      // (e.g. Suzuyo editing meriole's older transliterations). `editors` is an optional string[].
      const eds = Array.isArray(blk.editors) ? blk.editors.filter(Boolean) : [];
      let credit = `By: <span>${esc(blk.by || 'unknown')}</span>`;
      if (eds.length) credit += ` · edited by <span>${esc(eds.join(', '))}</span>`;
      body.innerHTML = `<div class="np-lyrics-lines">${rows}</div><div class="np-lyrics-credit">${credit}</div>`
        + `<button class="np-lyrics-copy" type="button" aria-label="Copy lyrics">${COPY_SVG}<span>Copy lyrics</span></button>`;
    }
    // credits used to live under the lyrics — they now render in the Info panel (renderInfo)
    const cw = container.querySelector('.np-credits-wrap'); if (cw) cw.remove();
  }
  function renderLyrics() {
    // Vietnamese (systina2642) exists only for some tracks — show the タブ only when present,
    // and if we're on it when switching to a track without it, fall back to Japanese.
    const rec = lyricsRec();
    const hasVi = !!(rec && rec.vi && rec.vi.lines && rec.vi.lines.length);
    document.querySelectorAll('.np-lang-vi').forEach(b => { b.hidden = !hasVi; });
    if (!hasVi && curLang === 'vi') {
      curLang = 'jp';
      document.querySelectorAll('.np-lang-btn').forEach(x => {
        const on = x.dataset.lang === 'jp';
        x.classList.toggle('active', on); x.setAttribute('aria-selected', String(on)); x.tabIndex = on ? 0 : -1;
      });
    }
    renderInto($('#np-lyrics-scroll')); renderInto($('#np-sheet-lyrics'));
  }

  // Info panel — track metadata + the song staff credits. Rendered into the mobile Info view
  // (#np-info-scroll, opened by the top-right Info button) and the web Info tab (#np-sheet-info-scroll).
  function infoHTML() {
    const q = queue[qi]; if (!q) return '';
    const a = ALB[q.ai]; if (!a) return '';
    const t = a.tracks[q.ti]; if (!t) return '';
    const genres = (t.genres && t.genres.length ? t.genres : a.genres) || [];
    const rows = [];
    rows.push(`<div class="np-info-row"><span class="np-info-k">Album</span><span class="np-info-v">${esc(a.title)}</span></div>`);
    if (a.year) rows.push(`<div class="np-info-row"><span class="np-info-k">Year</span><span class="np-info-v">${esc(a.year)}</span></div>`);
    rows.push(`<div class="np-info-row"><span class="np-info-k">Track</span><span class="np-info-v">${Number(t.track) || t.track} of ${a.tracks.length}</span></div>`);
    if (t.dur) rows.push(`<div class="np-info-row"><span class="np-info-k">Duration</span><span class="np-info-v">${fmt(t.dur)}</span></div>`);
    if (genres.length) rows.push(`<div class="np-info-row"><span class="np-info-k">Genre</span><span class="np-info-v">${esc(genres.join(' · '))}</span></div>`);
    const head = `<div class="np-info-hd"><div class="np-info-title">${esc(disp(t))}${t.instrumental ? ' <span class="np-info-inst">(inst)</span>' : ''}</div>`
      + `<div class="np-info-artist">${esc(a.artist || ART.name || '')}</div></div>`;
    return `<div class="np-info">${head}<div class="np-info-meta">${rows.join('')}</div>${creditsHTML()}</div>`;
  }
  function renderInfo() {
    const html = infoHTML();
    const m = $('#np-info-scroll'); if (m) m.innerHTML = html;
    const w = $('#np-sheet-info-scroll'); if (w) w.innerHTML = html;
  }
  // Language switch — keep both pills (mobile + web) in sync and re-render.
  Array.prototype.forEach.call(document.querySelectorAll('.np-lang-btn'), function (b) {
    b.addEventListener('click', function () {
      curLang = b.dataset.lang || 'jp';
      Array.prototype.forEach.call(document.querySelectorAll('.np-lang-btn'), function (x) {
        var on = x.dataset.lang === curLang;
        x.classList.toggle('active', on); x.setAttribute('aria-selected', String(on)); x.tabIndex = on ? 0 : -1;
      });
      renderLyrics();
    });
  });

  function next() {
    if (qi + 1 >= queue.length) appendFromStream();
    if (qi + 1 < queue.length) { qi++; reconcileWindow(); loadCurrent(true); return; }
    if (loopMode === 1 && stream.length) { setWindow(stream, 0); loadCurrent(true); return; }   // loop album/queue → wrap
    stopPlayback();
  }
  function prev() { if (audio.currentTime > 3) { audio.currentTime = 0; return; } if (qi > 0) { qi--; loadCurrent(true); } }

  /* ── Audio events ──────────────────────────────── */
  audio.addEventListener('seeking', () => { if (window.Scrobbler) window.Scrobbler.suspend(); });
  ['pause', 'waiting', 'ended'].forEach(event => audio.addEventListener(event, () => {
    if (window.Scrobbler) window.Scrobbler.suspend();
  }));
  audio.addEventListener('loadstart', () => { if (wantPlay) setPlaybackState('loading'); });
  audio.addEventListener('play', () => { if (wantPlay) setPlaybackState('buffering'); });
  // `playing`, not `play`, means decoded audio is actually able to advance.
  audio.addEventListener('playing', () => {
    if (!wantPlay) { audio.pause(); return; }
    interrupted = false;
    sourceLoading = false; seeking = false; playFailures = 0; fatalRetried = false;
    clearInterruptResume(); interruptResumeSpent = false;
    clearHoldRetry(); holdRetries = 0;
    lastCT = audio.currentTime; lastCTAt = Date.now();
    clearPlayRetry(); clearPlayAttemptTimer(); setPlaybackState('playing');
    reassertMediaSession();
    // Last.fm timestamps describe when audible playback began, not when the queue selected a track.
    if (scrobbleMeta && !scrobbleMeta.startedAt) {
      scrobbleMeta.startedAt = Math.floor(Date.now() / 1000);
      if (window.Scrobbler && window.Scrobbler.enabled) window.Scrobbler.track(scrobbleMeta);
    }
    if (scrobbleMeta && window.Scrobbler && window.Scrobbler.enabled) window.Scrobbler.playing(scrobbleMeta);
  });
  audio.addEventListener('canplay', () => { if (wantPlay && !interrupted) { if (audio.paused) setPlaybackState('buffering'); requestPlayback(); } });
  audio.addEventListener('loadeddata', () => { if (wantPlay) requestPlayback(); });
  audio.addEventListener('waiting', () => { if (wantPlay) setPlaybackState('buffering'); });
  audio.addEventListener('stalled', () => { if (wantPlay) setPlaybackState('buffering'); });
  audio.addEventListener('pause', () => {
    if (!wantPlay) { clearPlayRetry(); setPlaybackState('paused'); }
    else if (!audio.ended && !audio.error && !sourceLoading) markInterrupted();
    saveNowPlaying();
    // Only the media element can confirm completion. A near-end pause may be a network stall.
    if (!sourceLoading && wantPlay && audio.ended) handleEnd();
  });
  function handleEnd() {
    if (endHandled) return;
    endHandled = true;
    // Do not announce 'paused' to the OS between tracks: on Android that drops the media session's
    // active playback status at every boundary. Only a real user stop clears 'playing'.
    if (sleepEndOfTrack) { sleepEndOfTrack = false; wantPlay = false; syncQFoot(); audio.pause(); setPlaybackState('paused'); return; }
    if (loopMode === 2) { beginScrobbleCycle(); endHandled = false; audio.currentTime = 0; setPlaybackState('loading'); requestPlayback(); return; }
    next();
  }
  audio.addEventListener('ended', () => { if (!sourceLoading && audio.ended && wantPlay) handleEnd(); });
  audio.addEventListener('error', () => {
    recordPlayback('error');
    const code = audio.error && audio.error.code;
    if (code === 1) return; // MEDIA_ERR_ABORTED is normal during a source replacement
    if (wantPlay && recoverViaLocalCache()) return;   // offline → local cache or clean stop, never eternal buffering
    if (code === 2) { if (wantPlay) setPlaybackState('buffering'); return; } // retry network failures, not the next song
    // Chromium on a mobile network often surfaces a transient failure as decode (3) or
    // src-not-supported (4). Re-select the same source once — reloadPlayback preserves the
    // position — before declaring the track broken and jumping to an unrelated queue entry.
    if (wantPlay && !fatalRetried && !sourceLoading) {
      fatalRetried = true;
      recordPlayback('fatal-retry');
      reloadPlayback(true);
      return;
    }
    // Genuinely unavailable — but what happens next depends on whether the user can see it. In the
    // background Chromium can refuse to select a new source at all (every candidate track errors
    // out instantly, while the same URLs load fine once foregrounded), so auto-skip burns the
    // queue one entry per failure — observed walking ten tracks in 700ms. While hidden, HOLD the
    // queue position and let tryResume() reselect this same track on the next foreground instead.
    if (navigator.onLine === false) { sourceLoading = false; setPlaybackState('buffering'); return; }   // offline → wait for 'online'
    sourceLoading = false; clearPlayRetry();
    if (wantPlay && document.hidden) {
      recordPlayback('background-hold');
      interrupted = true; interruptResumeSpent = true;   // foreground tryResume() owns recovery
      setPlaybackState('failed'); saveNowPlaying();
      if (holdRetries < 2) {
        holdRetries++;
        holdRetryTimer = setTimeout(() => {
          holdRetryTimer = null;
          if (!document.hidden || !wantPlay || !interrupted || !audio.error) return;
          recordPlayback('hold-retry');
          resumePlayback(false);   // repair path → reloadPlayback reselects the SAME track
        }, 45000);
      }
      return;
    }
    wantPlay = false; setPlaybackState('failed');
    if (queue.length && qi < queue.length - 1) { toast('Track unavailable — skipping'); next(); }
    else toast('This track could not be played');
  });
  audio.addEventListener('loadedmetadata', () => {
    sourceLoading = false;
    if (pendingSeek != null) { try { audio.currentTime = pendingSeek; } catch (e) {} pendingSeek = null; }
    updatePositionState();
  });
  audio.addEventListener('timeupdate', () => {
    if (seeking) return;
    const c2 = document.getElementById('np2-cur'), d2 = document.getElementById('np2-dur');
    if (c2) c2.textContent = fmt(audio.currentTime);
    // Progress fill needs a duration; streamed R2 audio often reports audio.duration as NaN, which
    // used to freeze the bar at 0:00. Fall back to the catalog duration (curDur) via effectiveDur().
    const eDur = effectiveDur();
    if (eDur > 0) { setPct(Math.min(audio.currentTime, eDur) / eDur * 100); if (d2) d2.textContent = fmt(eDur); }
    updatePositionState();
    if (window.Scrobbler && window.Scrobbler.enabled) window.Scrobbler.tick(scrobbleMeta, audio.currentTime, audio.duration, !audio.paused && !audio.seeking && playbackState === 'playing');
    if ((npSaveT = (npSaveT + 1) % 20) === 0) saveNowPlaying();   // persist position ~every 20 ticks
  });
  audio.addEventListener('progress', () => {
    if (audio.buffered.length && audio.duration)
      setBuf(audio.buffered.end(audio.buffered.length-1) / audio.duration * 100);
  });

  /* Stall recovery: give mobile buffers a real chance (15s without currentTime movement) before
     intervening. Never clear wantPlay on a stall: try plain play() first when paused, reload at most
     twice per stall streak, then back off for 30s and keep retrying the same track/position. */
  let lastCT = -1, lastCTAt = Date.now();
  setInterval(() => {
    if (!wantPlay || !queue.length) { lastCT = audio.currentTime; lastCTAt = Date.now(); return; }
    if (interrupted || navigator.audioSession?.state === 'interrupted' || seeking || audio.seeking || (navigator.onLine === false && isBlobSrc())) { lastCT = audio.currentTime; lastCTAt = Date.now(); return; }
    if (Math.abs(audio.currentTime - lastCT) > 0.1) {
      lastCT = audio.currentTime; lastCTAt = Date.now();
      if (Date.now() - lastReloadAt > 30000) stallRecoveries = 0;
      return;
    }
    if (Date.now() - lastCTAt < 15000) return;
    lastCTAt = Date.now();
    if (navigator.onLine === false && recoverViaLocalCache()) return;
    if (!sourceLoading && audio.ended && !audio.seeking) { handleEnd(); return; }
    if (sourceLoading || playAttempt) return;
    if (audio.paused && !audio.error) { requestPlayback(); return; }
    if (stallRecoveries < 2) {
      stallRecoveries++;
      reloadPlayback();
    } else {
      clearPlayRetry();
      playRetry = setTimeout(() => {
        playRetry = null;
        if (!wantPlay || interrupted) return;
        stallRecoveries = 0;
        reloadPlayback();
      }, 30000);
    }
  }, 2500);
  window.addEventListener('online', () => {
    refreshAudioCacheIndex(true);
    if (offlineOK === false && MEDIA) probeOffline();   // offline launch disabled download UI → re-probe once online
    if (!wantPlay || interrupted || !queue.length) return;
    stallRecoveries = 0; playFailures = 0; lastCTAt = Date.now();
    if (audio.error) {
      reloadPlayback();
    }
    requestPlayback();
  });

  function setPct(p){ npFill.style.width=p+'%'; npThumb.style.left=p+'%'; npSeek.setAttribute('aria-valuenow', Math.round(p));
    const f=document.getElementById('np2-fill'), th=document.getElementById('np2-thumb');
    if(f) f.style.width=p+'%'; if(th) th.style.left=p+'%'; }
  function setBuf(p){ npBuf.style.width=p+'%'; }
  function setPlayingUI(playing) {
    npPlay.classList.toggle('playing', playing);
    npPlay.querySelector('.i-play').style.display  = playing ? 'none' : '';
    npPlay.querySelector('.i-pause').style.display = playing ? '' : 'none';
    const p2 = document.getElementById('np2-play');
    if (p2) { p2.classList.toggle('playing', playing);
      p2.querySelector('.i-play').style.display = playing ? 'none' : '';
      p2.querySelector('.i-pause').style.display = playing ? '' : 'none'; }
    npBar.classList.toggle('is-playing', playing);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = wantPlay ? 'playing' : 'paused';
    highlightPlaying();
  }

  function highlightPlaying() {
    document.querySelectorAll('.trk.playing').forEach(el => el.classList.remove('playing'));
    document.querySelectorAll('.alb-card.playing').forEach(el => el.classList.remove('playing'));
    const playAll = document.getElementById('play-all');
    const q = queue[qi];
    const isPlaying = q && !audio.paused;
    if (playAll) playAll.classList.toggle('lit', !!(isPlaying && q.ai === openAlbum));
    if (!q) return;
    if (view === 'album' && q.ai === openAlbum) {
      const li = trackList.querySelector(`.trk[data-ti="${q.ti}"]`);
      if (li) li.classList.toggle('playing', true), li.classList.toggle('paused', !isPlaying);
    }
  }

  /* ── NP controls ───────────────────────────────── */
  // Explicit play is allowed to replace a hung attempt. Automatic foreground recovery is not.
  function resumePlayback(explicit = true) {
    if (!queue.length) return;
    if (explicit) cancelPlayAttempt();
    playFailures = 0; stallRecoveries = 0; cacheFallbackDone = false;
    interrupted = false; wantPlay = true; lastCTAt = Date.now();
    if (shouldUseLocalCopy(queue[qi]) && !isBlobSrc()) {
      const pos = (pendingSeek != null ? pendingSeek : audio.currentTime) || 0;
      playCachedTrack(queue[qi], pos, true, explicit, navigator.onLine !== false);
      return;
    }
    const repair = !!audio.error || playbackState === 'failed' ||
      (explicit && !audio.paused && playbackState !== 'playing');
    activateOSAudio(); reassertMediaSession();
    if (repair) { reloadPlayback(explicit); return; }
    setPlaybackState('loading'); requestPlayback(explicit);
  }
  function togglePlay() {
    if (!queue.length) return;
    if (audio.paused || ['failed', 'blocked', 'interrupted'].includes(playbackState)) resumePlayback();
    else pausePlayback();
  }
  npPlay.addEventListener('click', togglePlay);
  $('#np-next').addEventListener('click', next);
  $('#np-prev').addEventListener('click', prev);
  function syncShuffleBtn() { const b = document.getElementById('np-shuffle'); if (b) b.classList.toggle('on', shuffle);
    document.getElementById('np2-shuffle')?.classList.toggle('on', shuffle); }
  function toggleShuffle() {
    shuffle = !shuffle; syncShuffleBtn();
    if (queue.length && stream.length) {
      const cur = queue[qi];
      const played = queue.slice(0, qi);                                  // keep what's already been played
      const seen = new Set(queue.slice(0, qi + 1).map(keyOf));
      let rest = stream.slice(streamStart + qi + 1).filter(x => !seen.has(keyOf(x)));
      if (!shuffle) {
        const rank = new Map(eligibleStream().map((x, i) => [keyOf(x), i]));
        rest.sort((a, b) => (rank.get(keyOf(a)) ?? Infinity) - (rank.get(keyOf(b)) ?? Infinity));
      }
      if (shuffle) shuf(rest);                                            // ...shuffled, or left in order
      stream = played.concat([cur], rest); streamStart = 0; qi = played.length;
      queue = stream.slice(0, qi + 1); appendFromStream();
      renderQueue(); saveNowPlaying();
    }
    syncQFoot(); saveSettings();
  }
  $('#np-shuffle').addEventListener('click', toggleShuffle);

  /* ── Shuffle-all, instrumental toggle, loop (optional buttons) ── */
  document.getElementById('shuffle-all-btn')?.addEventListener('click', shuffleAll);

  const instEl = document.getElementById('inst-toggle');     // checkbox switch inside the filter popover
  function syncInstBtn() {
    document.body.classList.toggle('inst-off', excludeInst);  // greys + disables instrumental rows
    if (instEl && 'checked' in instEl) instEl.checked = !excludeInst;   // checked = instrumentals shown
  }
  instEl?.addEventListener('change', () => {
    excludeInst = !instEl.checked; syncInstBtn(); saveSettings();
    if (view === 'album') openAlbumView(openAlbum);           // re-render in case nothing else triggers it
    pruneInstFromQueue();                                     // drop instrumentals from the live queue too
  });
  syncInstBtn();

  const loopBtn = document.getElementById('np-loop');
  function syncLoopBtn() {
    const l2 = document.getElementById('np2-loop');
    if (l2) { l2.classList.toggle('on', loopMode > 0); l2.classList.toggle('one', loopMode === 2); }
    if (!loopBtn) return; loopBtn.classList.toggle('on', loopMode > 0); loopBtn.classList.toggle('one', loopMode === 2);
    loopBtn.setAttribute('aria-label', ['Loop off','Loop album','Loop track'][loopMode]); loopBtn.title = ['Loop off','Loop album','Loop track'][loopMode]; }
  // Cycle off → album(dot) → track(1). Entering album mode confines the live queue to the current
  // track's album (and it loops within it); leaving it restores the full-discography queue. The
  // current track keeps playing — only the surrounding queue is reshaped.
  function cycleLoop() {
    const prev = loopMode;
    loopMode = (loopMode + 1) % 3; syncLoopBtn(); syncQFoot(); saveSettings();
    const cur = queue[qi]; if (!cur) return;
    if (loopMode === 1) {                                    // → album mode: confine to this album
      let s = buildQueue(cur.ai, true);
      let idx = s.findIndex(x => keyOf(x) === keyOf(cur)); if (idx < 0) { s.unshift(cur); idx = 0; }
      setWindow(s, idx, true); renderQueue(); saveNowPlaying();
    } else if (prev === 1 && !shuffle) {                     // left album mode: back to the whole discography
      const s = eligibleStream();
      let idx = s.findIndex(x => keyOf(x) === keyOf(cur));
      setWindow(s, idx < 0 ? 0 : idx, true); renderQueue(); saveNowPlaying();
    }
  }
  loopBtn?.addEventListener('click', cycleLoop);

  /* volume */
  const volSlider = $('#np-vol-slider');
  function applyVol(v){ audio.volume = v/100; audio.muted = v==0;
    volSlider.style.background = `linear-gradient(90deg, var(--accent) ${v}%, var(--panel-inset) ${v}%)`; }
  applyVol(85);
  volSlider.addEventListener('input', () => { applyVol(+volSlider.value); saveSettings(); });
  $('#np-mute').addEventListener('click', () => { audio.muted = !audio.muted; npBar.classList.toggle('muted', audio.muted); saveSettings(); });

  /* ── In-screen (full player) transport — mirrors the mini-bar; every element optional ── */
  $('#np2-play')?.addEventListener('click', togglePlay);
  $('#np2-prev')?.addEventListener('click', prev);
  $('#np2-next')?.addEventListener('click', next);
  $('#np2-shuffle')?.addEventListener('click', toggleShuffle);
  $('#np2-loop')?.addEventListener('click', cycleLoop);
  const np2Seek = $('#np2-seek'), np2Fill = $('#np2-fill'), np2Thumb = $('#np2-thumb');
  if (np2Seek) {
    const to = cx => { const r = np2Seek.getBoundingClientRect(); const p = Math.min(1, Math.max(0, (cx - r.left) / r.width));
      if (np2Fill) np2Fill.style.width = (p*100) + '%'; if (np2Thumb) np2Thumb.style.left = (p*100) + '%';
      np2Seek.setAttribute('aria-valuenow', Math.round(p*100)); return p; };
    np2Seek.addEventListener('pointerdown', e => { if (!effectiveDur()) return; seeking = true; try { np2Seek.setPointerCapture(e.pointerId); } catch (_) {} to(e.clientX); });
    np2Seek.addEventListener('pointermove', e => { if (seeking) to(e.clientX); });
    np2Seek.addEventListener('pointerup', e => { if (!seeking) return; const p = to(e.clientX); seeking = false; applySeek(p * effectiveDur()); });
    // If the drag is cancelled or capture is lost (iOS reinterprets the touch as a scroll, the
    // gesture is interrupted, etc.) pointerup never fires — clear `seeking` so timeupdate resumes
    // moving the playhead instead of freezing.
    const np2Abort = () => { if (seeking) seeking = false; };
    np2Seek.addEventListener('pointercancel', np2Abort);
    np2Seek.addEventListener('lostpointercapture', np2Abort);
  }

  /* ── Queue panel (Spotify-style: pinned now-playing + reorderable/removable upcoming) ── */
  const queuePanel = document.getElementById('queue-panel'), queueList = document.getElementById('queue-list'),
        qNow = document.getElementById('q-now'), qSub = document.getElementById('q-sub'), qTimerPop = document.getElementById('q-timer-pop');

  const qCover = a => a && a.cover_url
    ? `<img class="q-cover" src="${esc(a.cover_url)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'"/>`
    : '<span class="q-cover"></span>';
  // instrumental versions share a title with their vocal track — mark them so the queue reads clearly
  const qName = t => esc(disp(t)) + (t.instrumental ? ' <em class="q-inst">inst</em>' : '');

  const qHistory = document.getElementById('q-history');
  function renderQueue() {
    if (!queueList) return;
    const cur = queue[qi];
    if (qSub) qSub.textContent = cur ? ('Playing · ' + (ALB[cur.ai] ? ALB[cur.ai].title : '')) : '';
    // played history (above the now-playing) — dimmed, tap to jump back; not reorderable
    if (qHistory) {
      let h = '';
      for (let i = 0; i < qi; i++) { const q = queue[i], a = ALB[q.ai], t = a.tracks[q.ti];
        h += `<li class="q-item q-played" data-i="${i}"><div class="q-row">${qCover(a)}<span class="q-meta"><span class="q-t">${qName(t)}</span><span class="q-a">${esc(a.title)}</span></span></div></li>`;
      }
      qHistory.innerHTML = h;
    }
    if (qNow) {
      if (cur) { const a = ALB[cur.ai], t = a.tracks[cur.ti];
        qNow.innerHTML = `<div class="q-now-row">${qCover(a)}<span class="q-meta"><span class="q-t">${qName(t)}</span><span class="q-a">${esc(a.title)}</span></span><span class="q-now-ic"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span></div>`;
      } else qNow.innerHTML = '';
    }
    const up = []; for (let i = qi + 1; i < queue.length; i++) up.push(i);
    if (!up.length) { queueList.innerHTML = '<li class="q-empty">Nothing queued next</li>'; syncQFoot(); return; }
    queueList.innerHTML = up.map(i => {
      const q = queue[i], a = ALB[q.ai], t = a.tracks[q.ti];
      return `<li class="q-item" data-i="${i}">
        <div class="q-del" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M9 6V4h6v2M7 6l1 14h8l1-14"/></svg></div>
        <div class="q-row">${qCover(a)}<span class="q-meta"><span class="q-t">${qName(t)}</span><span class="q-a">${esc(a.title)}</span></span>
          <button class="q-handle" aria-label="Drag to reorder" tabindex="-1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9h16M4 15h16"/></svg></button></div>
      </li>`;
    }).join('');
    syncQFoot();
  }

  // upcoming-only edits keep qi fixed (everything acted on is after the current track); mirror to the stream
  function removeFromQueue(i) { if (i <= qi || i >= queue.length) return;
    queue.splice(i, 1); if (stream.length) stream.splice(streamStart + i, 1);
    reconcileWindow(); renderQueue(); saveNowPlaying(); }
  // tap a played track (history) → jump back to it
  qHistory?.addEventListener('click', e => { const li = e.target.closest('.q-item'); if (!li) return;
    qi = +li.dataset.i; reconcileWindow(); loadCurrent(true); });

  const queueBtn = document.getElementById('queue-btn');
  const queueOpen = () => !!queuePanel && queuePanel.classList.contains('open');
  // The current app state as a canonical pretty path (matches the shareable links).
  const albumSlugFor = ai => (ALB[ai] && ALB[ai].share_slug) || String(ai);
  function routePath() {
    if (npScreen) { const q = queue[qi]; return q ? (APP_BASE + 't/' + albumSlugFor(q.ai) + '/' + (q.ti + 1)) : (APP_BASE + 't'); }   // track number is 1-based in the URL
    if (view === 'album' && openAlbum >= 0) return APP_BASE + 'a/' + albumSlugFor(openAlbum);
    return APP_BASE;
  }
  // push=true adds a history entry (Back returns here); false replaces (no entry — auto-advance, normalize).
  function writeRoute(push) {
    if (routing) return;                          // applyRoute() is driving the views from the URL — don't fight it
    const p = routePath();
    if (location.pathname === p && !location.hash) return;   // already canonical
    try { history[push ? 'pushState' : 'replaceState'](null, '', p); } catch (e) {}
  }
  function openQueue(pushHash) {
    if (!queuePanel || !queue.length) return;
    renderQueue(); queuePanel.classList.add('open'); queueBtn?.classList.add('on'); document.body.classList.add('np-open');
    npScreen = true;
    // open on the player view, at rest (full player, queue hidden until swiped up), queue tab (not lyrics)
    queuePanel.classList.remove('show-lyrics');
    // keep the web Up-next/Lyrics tab buttons in sync with the panel reset (else "Lyrics" stays
    // highlighted while the queue is shown after switching tracks — desktop bug)
    queuePanel.querySelectorAll('.np-tab[data-webtab]').forEach(function (t) {
      var on = t.dataset.webtab === 'upnext';
      t.classList.toggle('active', on); t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
    });
    document.getElementById('np-view-player')?.classList.remove('q-up');
    const qs = document.getElementById('np-queue-scroll'); if (qs) qs.scrollTop = 0;
    document.getElementById('np-seg-song')?.click();
    // start the queue at the currently-playing track (web/tablet show it immediately; mobile re-anchors on swipe-up)
    requestAnimationFrame(() => window.__npAnchorQueue && window.__npAnchorQueue());
    if (pushHash) writeRoute(true);   // history entry → Back closes the screen
  }
  function closeQueue(popHash) {
    if (!queuePanel) return;
    queuePanel.classList.remove('open'); queueBtn?.classList.remove('on'); document.body.classList.remove('np-open');
    document.getElementById('np-view-player')?.classList.remove('q-up');
    npScreen = false;
    if (popHash) writeRoute(true);   // reflect the album/shelf we returned to
  }
  // The queue button opens the now-playing screen AND rides straight up into the queue
  // (the grip's reveal animation), rather than landing at rest. rAF so the q-up transition plays.
  queueBtn?.addEventListener('click', e => {
    e.stopPropagation();
    if (queueOpen()) { closeQueue(true); return; }
    openQueue(true);
    requestAnimationFrame(() => requestAnimationFrame(() => window.__npEnterQueue && window.__npEnterQueue()));
  });
  document.getElementById('queue-close')?.addEventListener('click', () => closeQueue(true));

  /* tap an upcoming item → jump to it (suppressed right after a swipe/drag) */
  let suppressClick = false;
  queueList?.addEventListener('click', e => {
    if (suppressClick || e.target.closest('.q-handle')) return;
    const li = e.target.closest('.q-item'); if (!li) return;
    qi = +li.dataset.i; loadCurrent(true);
  });

  /* swipe-left to remove (on the row); the handle is reserved for reordering */
  let swipe = null;
  queueList?.addEventListener('pointerdown', e => {
    if (e.target.closest('.q-handle')) return;
    const row = e.target.closest('.q-row'), item = e.target.closest('.q-item');
    if (!row || !item) return;
    swipe = { item, row, x0: e.clientX, y0: e.clientY, dx: 0, active: false, decided: false, id: e.pointerId };
  });
  queueList?.addEventListener('pointermove', e => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const dx = e.clientX - swipe.x0, dy = e.clientY - swipe.y0;
    if (!swipe.decided) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      swipe.decided = true; swipe.active = Math.abs(dx) > Math.abs(dy);   // horizontal → swipe, else let it scroll
      if (swipe.active) { swipe.row.style.transition = 'none'; try { queueList.setPointerCapture(e.pointerId); } catch (_) {} }
    }
    if (!swipe.active) return;
    swipe.dx = Math.min(0, dx);
    swipe.row.style.transform = `translateX(${swipe.dx}px)`;
  });
  function endSwipe(e) {
    if (!swipe || (e && e.pointerId !== swipe.id)) return;
    const s = swipe; swipe = null;
    if (!s.active) return;
    suppressClick = true; setTimeout(() => { suppressClick = false; }, 320);
    s.row.style.transition = '';
    if (s.dx < -s.row.offsetWidth * 0.4) { s.row.style.transform = 'translateX(-100%)'; setTimeout(() => removeFromQueue(+s.item.dataset.i), 160); }
    else s.row.style.transform = '';
  }
  queueList?.addEventListener('pointerup', endSwipe);
  queueList?.addEventListener('pointercancel', endSwipe);

  /* drag the handle to reorder (live) */
  let drag = null;
  queueList?.addEventListener('pointerdown', e => {
    const handle = e.target.closest('.q-handle'); if (!handle) return;
    e.preventDefault();
    drag = { item: handle.closest('.q-item'), id: e.pointerId };
    drag.item.classList.add('dragging');
    try { queueList.setPointerCapture(e.pointerId); } catch (_) {}
  });
  // FLIP: slide a displaced neighbour from its old spot to its new one instead of jumping
  function flipSwap(sibling, move) {
    const y0 = sibling.getBoundingClientRect().top;
    move();
    const dy = y0 - sibling.getBoundingClientRect().top;
    if (!dy) return;
    sibling.style.transition = 'none'; sibling.style.transform = `translateY(${dy}px)`;
    requestAnimationFrame(() => { sibling.style.transition = 'transform .2s ease'; sibling.style.transform = ''; });
  }
  queueList?.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const y = e.clientY, prev = drag.item.previousElementSibling, nextEl = drag.item.nextElementSibling;
    if (prev && y < prev.getBoundingClientRect().top + prev.offsetHeight / 2) flipSwap(prev, () => queueList.insertBefore(drag.item, prev));
    else if (nextEl && y > nextEl.getBoundingClientRect().top + nextEl.offsetHeight / 2) flipSwap(nextEl, () => queueList.insertBefore(nextEl, drag.item));
  });
  function endDrag(e) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const d = drag; drag = null; d.item.classList.remove('dragging');
    suppressClick = true; setTimeout(() => { suppressClick = false; }, 320);
    const order = [...queueList.querySelectorAll('.q-item')].map(li => queue[+li.dataset.i]);
    queue.splice(qi + 1, order.length, ...order);                        // replace the upcoming slice
    if (stream.length) stream.splice(streamStart + qi + 1, order.length, ...order);   // keep the stream in sync
    renderQueue(); saveNowPlaying();
  }
  queueList?.addEventListener('pointerup', endDrag);
  queueList?.addEventListener('pointercancel', endDrag);

  /* ── Footer: shuffle / repeat / timer ── */
  function syncQFoot() {
    const sh = document.getElementById('q-shuffle'), rp = document.getElementById('q-repeat'),
          rl = document.getElementById('q-repeat-lbl'), tm = document.getElementById('q-timer'), tl = document.getElementById('q-timer-lbl');
    if (sh) sh.classList.toggle('on', shuffle);
    if (rp) rp.classList.toggle('on', loopMode > 0);
    if (rl) rl.textContent = ['Repeat', 'Repeat album', 'Repeat track'][loopMode];
    const on = !!sleepTimer || sleepEndOfTrack;
    if (tm) tm.classList.toggle('on', on);
    if (tl) tl.textContent = on ? 'Timer on' : 'Timer';
  }
  document.getElementById('q-shuffle')?.addEventListener('click', toggleShuffle);   // on = shuffled · off = source order
  document.getElementById('q-repeat')?.addEventListener('click', cycleLoop);

  function setSleep(v) {
    clearTimeout(sleepTimer); sleepTimer = null; sleepEndOfTrack = false;
    if (v === 'track') sleepEndOfTrack = true;
    else if (v > 0) sleepTimer = setTimeout(() => { sleepTimer = null; wantPlay = false; audio.pause(); toast('Sleep timer — paused'); syncQFoot(); }, v * 60000);
    syncQFoot();
  }
  document.getElementById('q-timer')?.addEventListener('click', e => { e.stopPropagation(); if (qTimerPop) qTimerPop.hidden = !qTimerPop.hidden; });
  qTimerPop?.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const v = b.dataset.min; setSleep(v === 'track' ? 'track' : +v); qTimerPop.hidden = true; });
  document.addEventListener('click', e => { if (qTimerPop && !qTimerPop.hidden && !e.target.closest('.q-timer-wrap')) qTimerPop.hidden = true; });

  /* ── Marquee long now-playing title ────────────── */
  function applyMarquee() {
    if (!npTitleIn) return;
    npTitleIn.classList.remove('marquee'); npTitleIn.style.removeProperty('--shift');
    requestAnimationFrame(() => {
      const over = npTitleIn.scrollWidth - npTitle.clientWidth;
      if (over > 6) { npTitleIn.style.setProperty('--shift', '-' + over + 'px'); npTitleIn.classList.add('marquee'); }
    });
  }

  /* ── Tap the now-playing bar → jump to that album/track ── */
  function jumpToCurrent() {
    const q = queue[qi]; if (!q) return;
    openAlbumView(q.ai);
    const li = trackList.querySelector(`.trk[data-ti="${q.ti}"]`);
    if (li) li.scrollIntoView({ block: 'center' });
  }
  // Tapping the mini-player opens the now-playing screen (its own route, YouTube-Music style).
  npCover.addEventListener('click', () => openQueue(true));
  $('.np-main')?.addEventListener('click', () => openQueue(true));
  // "Jump to this album" moves onto the screen's album line, preserving the old behaviour.
  // the click that trails a completed swipe (Android Chrome fires one) is not a tap
  $('#np-hero-sub')?.addEventListener('click', () => { if (window.__npSwipedRecently && window.__npSwipedRecently()) return; closeQueue(true); jumpToCurrent(); });

  /* ── Toast ─────────────────────────────────────── */
  let toastT;
  function toast(msg) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
    el.textContent = msg; el.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2600);
  }

  /* seek (click + drag) */
  // Prefer the real audio duration; fall back to the catalog's when it's Infinity/0 (some streams).
  function effectiveDur() { return (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : curDur; }
  // Seek, then confirm it landed — iOS streamed audio sometimes ignores the first currentTime set
  // (UI jumps but playback stays put). If it didn't take, re-apply once.
  function applySeek(sec) {
    const dur = effectiveDur();
    if (!dur) return;
    const target = Math.max(0, Math.min(sec, dur - 0.1));
    try { audio.currentTime = target; } catch (e) {}
    const t = setTimeout(() => {
      if (Math.abs(audio.currentTime - target) > 1.5) { try { audio.currentTime = target; } catch (e) {} }
    }, 350);
    audio.addEventListener('seeked', () => clearTimeout(t), { once: true });
  }
  function seekTo(clientX) {
    const r = npSeek.getBoundingClientRect();
    const p = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    setPct(p*100);
    npTip.hidden = false;
    npTip.textContent = fmt(p * effectiveDur());
    npTip.style.left = (p*100) + '%';
    return p;
  }
  npSeek.addEventListener('pointerdown', e => { if (!effectiveDur()) return; seeking = true; npBar.classList.add('seeking'); npSeek.setPointerCapture(e.pointerId); seekTo(e.clientX); });
  npSeek.addEventListener('pointermove', e => { if (seeking) seekTo(e.clientX); });
  npSeek.addEventListener('pointerup',   e => { if (!seeking) return; const p = seekTo(e.clientX); seeking = false; npBar.classList.remove('seeking'); npTip.hidden = true; applySeek(p * effectiveDur()); });
  // Abort a cancelled / capture-lost drag (see np2Seek) so `seeking` can't stick and freeze the bar.
  const npSeekAbort = () => { if (!seeking) return; seeking = false; npBar.classList.remove('seeking'); npTip.hidden = true; };
  npSeek.addEventListener('pointercancel', npSeekAbort);
  npSeek.addEventListener('lostpointercapture', npSeekAbort);

  /* ── Media Session (lock screen / AirPods) ─────── */
  function updatePositionState() {
    const ms = navigator.mediaSession;
    if (!ms || !ms.setPositionState || !audio.duration || !isFinite(audio.duration)) return;
    try {
      ms.setPositionState({ duration: audio.duration,
        position: Math.min(audio.currentTime, audio.duration), playbackRate: audio.playbackRate || 1 });
    } catch (e) {}
  }
  let lastMetaKey = '', msHandlersBound = false;
  function setMediaSession(a, t) {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    // Rebuilding MediaMetadata on every 'playing' re-fetches artwork and churns on Android.
    const key = (a.album || a.title || '') + '|' + (a.artist || ART.mediaArtist || ART.name || '') + '|' + (t.title || '');
    if (key !== lastMetaKey) {
      lastMetaKey = key;
      const art = a.cover_url;
      try { ms.metadata = new MediaMetadata({
        title: disp(t) + (t.instrumental ? ' (inst)' : ''), artist: a.artist || ART.mediaArtist || ART.name || '', album: a.title,
        // Cover URLs are AVIF in the current catalogue. Omitting `type` avoids falsely declaring them JPEG
        // and lets the OS/browser decode any format it supports.
        artwork: ['256x256','512x512','1000x1000'].map(s => ({ src: art, sizes: s }))
      }); } catch (e) { recordPlayback('metadata-unavailable'); }
    }
    if (!msHandlersBound) {
      msHandlersBound = true;
      const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch (e) {} };
      set('play',  () => resumePlayback());
      set('pause', () => {
        if (navigator.audioSession?.state === 'interrupted' && wantPlay) markInterrupted();
        else pausePlayback();
      });
      set('nexttrack', next);
      set('previoustrack', prev);
      set('seekbackward', e => { applySeek(audio.currentTime - (e.seekOffset || 10)); updatePositionState(); });
      set('seekforward', e => { applySeek(audio.currentTime + (e.seekOffset || 10)); updatePositionState(); });
      set('stop', pausePlayback);
      set('seekto', e => { applySeek(e.seekTime); updatePositionState(); });   // lock-screen / Control Center scrubber
    }
    updatePositionState();
  }

  // Publish metadata and handlers. The OS still decides which app receives media commands.
  function reassertMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const q = queue[qi]; if (!q) return;
    const a = ALB[q.ai]; if (!a) return;
    const t = a.tracks[q.ti]; if (!t) return;
    setMediaSession(a, t);
    navigator.mediaSession.playbackState = wantPlay ? 'playing' : 'paused';
  }

  // Resume only when returning to the page, or when a supported Audio Session reports
  // the interruption has ended. Never spend retry budgets fighting another app in the background.
  function tryResume() {
    recordPlayback('foreground');
    interruptResumeSpent = false;   // back in the app: the next interruption deserves a fresh auto-recover
    clearHoldRetry();              // the app is visible now — the hold-retry timer has nothing left to do
    if (wantPlay && audio.src && navigator.audioSession?.state !== 'interrupted' &&
        (audio.paused || interrupted)) resumePlayback(false);
  }
  navigator.audioSession?.addEventListener?.('statechange', () => {
    recordPlayback('audio-session');
    if (navigator.audioSession.state === 'interrupted') markInterrupted();
    else if (interrupted && wantPlay && !document.hidden) resumePlayback(false);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tryResume(); });
  // No window 'focus' handler: on Android, pulling down the notification shade fires focus and must
  // never kick off a resume/reload while the OS or another app is touching the media session.
  window.addEventListener('pageshow', tryResume);
  let rzT; window.addEventListener('resize', () => { clearTimeout(rzT); rzT = setTimeout(applyMarquee, 150); });

  /* ── Routing ───────────────────────────────────── */
  // Load a specific track paused (autoplay is blocked before a user gesture) — for shared #np links.
  function cueTrack(ai, ti) {
    const track = (ALB[ai] && ALB[ai].tracks[ti]) ? { ai, ti, inst: !!ALB[ai].tracks[ti].instrumental } : null;
    if (track && excludeInst && track.inst) { toast('Instrumental tracks are excluded'); return; }
    const s = eligibleStream();
    let idx = s.findIndex(x => x.ai === ai && x.ti === ti);
    if (idx < 0 && track && !(excludeInst && track.inst)) { let ins = s.findIndex(y => y.ai === ai); if (ins < 0) ins = 0; s.splice(ins, 0, track); idx = ins; }
    // Preserve the restored shuffle flag. Forcing it off here let a page reload on Android
    // (applyRoute → cueTrack) flatten a shuffled session back into catalogue order. With shuffle
    // on, shuffle the remaining stream and pin the cued track first — the same shape as an album
    // shuffle, so the cued track starts immediately while "what plays next" stays shuffled.
    if (shuffle) {
      const cur = idx >= 0 ? s.splice(idx, 1)[0] : null;
      shuf(s);
      if (cur) { s.unshift(cur); idx = 0; }
    }
    syncShuffleBtn();
    setWindow(s, idx < 0 ? 0 : idx);
    loadCurrent(false);
  }
  // Resolve an album <slug> (or a legacy numeric index) to a catalog index; -1 if unknown.
  function resolveAlbum(s) {
    s = decodeURIComponent(String(s));
    if (slugToIdx[s] != null) return slugToIdx[s];
    if (/^\d+$/.test(s) && ALB[+s]) return +s;
    return -1;
  }
  // Read the current URL into a route intent. Prefers the pretty path; falls back to the legacy
  // #a=/#np= hashes (old shared links, and the OG share pages still redirect to those).
  function parseRoute() {
    const rel = location.pathname.indexOf(APP_BASE) === 0 ? location.pathname.slice(APP_BASE.length) : '';
    let m;
    if (m = rel.match(/^a\/([^/]+)\/?$/))         { const ai = resolveAlbum(m[1]); if (ai >= 0) return { kind: 'album', ai }; }
    if (m = rel.match(/^t\/([^/]+)\/(\d+)\/?$/))  { const ai = resolveAlbum(m[1]), ti = +m[2] - 1; if (ai >= 0 && ti >= 0) return { kind: 'track', ai, ti }; }   // 1-based in URL → 0-based index
    if (/^t\/?$/.test(rel)) return { kind: 'np' };
    const h = location.hash;
    if (m = h.match(/^#np(?:=(\d+)\.(\d+))?/)) return m[1] != null ? { kind: 'track', ai: +m[1], ti: +m[2] } : { kind: 'np' };
    if (m = h.match(/^#a=(.+)$/)) { const ai = resolveAlbum(m[1]); if (ai >= 0) return { kind: 'album', ai }; }
    return { kind: 'shelf' };
  }
  function applyRoute() {
    routing = true;
    try {
      const r = parseRoute();
      if (r.kind === 'track') {
        const cur = queue[qi];
        if (!(cur && cur.ai === r.ai && cur.ti === r.ti) && ALB[r.ai] && ALB[r.ai].tracks[r.ti]) cueTrack(r.ai, r.ti);
        queue.length ? openQueue(false) : closeQueue(false);
      } else if (r.kind === 'np') {
        queue.length ? openQueue(false) : closeQueue(false);
      } else {
        if (npScreen) closeQueue(false);         // navigated away from a track → leave the screen
        if (r.kind === 'album' && ALB[r.ai]) { if (openAlbum !== r.ai || view !== 'album') openAlbumView(r.ai); }
        else if (view === 'album') backToShelf();
      }
    } finally { routing = false; }
    writeRoute(false);   // normalize the address bar to the canonical pretty path (rewrites legacy hashes)
  }
  window.addEventListener('popstate', applyRoute);

  /* ── Top-right button: Settings on the shelf, album Download in album view ── */
  const topBtn = $('#top-btn'), setPop = $('#settings-pop'), amMenu = $('#album-menu');
  function setDark(on) { document.body.classList.toggle('dark-mode', on); localStorage.setItem('theme', on ? 'dark' : 'light'); const c = $('#set-dark'); if (c) c.checked = on; }
  // reflect current theme into the settings switch
  { const c = $('#set-dark'); if (c) c.checked = document.body.classList.contains('dark-mode'); }

  // Styled confirm dialog for destructive actions (removing offline downloads). Returns a Promise<bool>.
  const cModal = $('#confirm-modal');
  function confirmDialog({ title, body, ok = 'Remove' }) {
    return new Promise(resolve => {
      if (!cModal) { resolve(window.confirm(body || title)); return; }
      $('#confirm-title').textContent = title; $('#confirm-body').textContent = body || '';
      const okBtn = $('#confirm-ok'), cancelBtn = $('#confirm-cancel'); okBtn.textContent = ok;
      cModal.hidden = false; okBtn.focus();
      const done = v => {
        cModal.hidden = true;
        okBtn.removeEventListener('click', onOk); cancelBtn.removeEventListener('click', onCancel);
        cModal.removeEventListener('click', onBack); document.removeEventListener('keydown', onKey, true);
        resolve(v);
      };
      const onOk = () => done(true), onCancel = () => done(false);
      const onBack = e => { if (e.target === cModal) done(false); };
      const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } else if (e.key === 'Enter') { e.stopPropagation(); done(true); } else { e.stopPropagation(); } };
      okBtn.addEventListener('click', onOk); cancelBtn.addEventListener('click', onCancel);
      cModal.addEventListener('click', onBack); document.addEventListener('keydown', onKey, true);   // capture: keep player shortcuts from firing
    });
  }

  async function syncTopBtn() {
    if (!topBtn) return;
    const amLabel = document.getElementById('am-download-label');
    if (view === 'album' && openAlbum >= 0 && offlineOK) {
      topBtn.dataset.mode = 'download';                       // kebab: opens the album menu
      topBtn.setAttribute('aria-label', 'Album options'); topBtn.title = 'Album options';
      const st = dlState[openAlbum];
      if (st?.active) {
        const pct = st.total ? Math.round(st.done / st.total * 100) : 0;
        topBtn.classList.add('state-dl'); topBtn.classList.remove('state-done');
        topBtn.style.setProperty('--dl', pct);
        if (amLabel) amLabel.textContent = `Downloading ${pct}%… (tap to cancel)`;
      } else {
        const s = await albumSavedState(openAlbum);
        const done = s.total > 0 && s.done >= s.total;
        topBtn.classList.remove('state-dl'); topBtn.classList.toggle('state-done', done);
        if (amLabel) amLabel.textContent = done ? 'Remove download' : (s.done ? `Download for offline (${s.done}/${s.total} cached)` : 'Download for offline');
      }
    } else {
      topBtn.dataset.mode = 'settings';
      topBtn.classList.remove('state-dl', 'state-done');
      topBtn.setAttribute('aria-label', 'Settings'); topBtn.title = 'Settings';
      if (amMenu) amMenu.hidden = true;                       // leaving album view closes the album menu
    }
  }
  // The album-view kebab's Download/Remove action (was the top-btn's direct click).
  async function albumDownloadAction() {
    const ai = openAlbum;
    if (dlState[ai]?.active) { cancelDownload(ai); return; }
    const s = await albumSavedState(ai);
    if (s.total > 0 && s.done >= s.total) {
      if (await confirmDialog({ title: 'Remove download?', body: `“${ALB[ai].title}” will be removed from this device. You can download it again anytime.`, ok: 'Remove' })) removeAlbum(ai);
    } else { requestPersist(); downloadAlbum(ai); }
  }
  topBtn?.addEventListener('click', e => {
    e.stopPropagation();
    // In an album the button is a kebab → open the album menu (Download + Share); on the shelf it's Settings.
    if (topBtn.dataset.mode === 'download') {
      const open = amMenu.hidden; amMenu.hidden = !open; topBtn.setAttribute('aria-expanded', String(open));
    } else {
      const open = setPop.hidden; setPop.hidden = !open; topBtn.setAttribute('aria-expanded', String(open));
      if (open) syncInstallRow();   // refresh "Install app" visibility when the menu opens
    }
  });
  $('#am-download')?.addEventListener('click', () => { amMenu.hidden = true; topBtn.setAttribute('aria-expanded', 'false'); albumDownloadAction(); });
  $('#am-share')?.addEventListener('click', () => { amMenu.hidden = true; topBtn.setAttribute('aria-expanded', 'false'); copyText(shareUrl(openAlbum)); });
  $('#set-dark')?.addEventListener('change', e => setDark(e.target.checked));
  $('#set-clear')?.addEventListener('click', async () => {
    const n = loadSavedList().size;
    if (await confirmDialog({ title: 'Clear all downloads?', body: `${n} saved album${n > 1 ? 's' : ''} will be removed from this device.`, ok: 'Clear all' })) clearAllDownloads();
  });
  document.addEventListener('click', e => {
    if (setPop && !setPop.hidden && !e.target.closest('#settings-pop') && !e.target.closest('#top-btn')) {
      setPop.hidden = true; topBtn.setAttribute('aria-expanded', 'false');
    }
    if (amMenu && !amMenu.hidden && !e.target.closest('#album-menu') && !e.target.closest('#top-btn')) {
      amMenu.hidden = true; topBtn.setAttribute('aria-expanded', 'false');
    }
  });

  /* ── Keyboard ──────────────────────────────────── */
  let hintT; function hint(){ kbHint.classList.add('show'); clearTimeout(hintT); hintT=setTimeout(()=>kbHint.classList.remove('show'),2200); }
  document.addEventListener('keydown', e => {
    const tag = document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') { if (e.key === 'Escape') document.activeElement.blur(); return; }
    switch (e.key) {
      case ' ': e.preventDefault(); togglePlay(); hint(); break;
      case 'ArrowRight': if (effectiveDur()) { applySeek(audio.currentTime + 10); hint(); } break;
      case 'ArrowLeft':  if (effectiveDur()) { applySeek(audio.currentTime - 10); hint(); } break;
      case 'n': case 'N': next(); hint(); break;
      case 'p': case 'P': prev(); hint(); break;
      case 'm': case 'M': audio.muted = !audio.muted; npBar.classList.toggle('muted', audio.muted); hint(); break;
      case '/': e.preventDefault(); if (view==='shelf') searchEl.focus(); hint(); break;
      case 'Escape': if (npScreen) closeQueue(true); else if (view === 'album') backToShelf(); break;
    }
  });

  /* ── Copy toolkit ──────────────────────────────────
     Long-press (mobile) or right-click (desktop) on any track/album surface → a small menu with
     copy actions. In album view, desktop hover also shows an inline copy button on the album name
     and each track; clicking the album name copies it too. Clipboard has a legacy fallback. */
  (function(){
    const hoverCapable = !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);

    // clipboard (secure-context API + execCommand fallback for http/file)
    function copyText(text){
      if (!text) return;
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(() => toast('Copied'), () => legacyCopy(text));
      } else legacyCopy(text);
    }
    function legacyCopy(text){
      try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
        document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
        const ok = document.execCommand('copy'); document.body.removeChild(ta);
        toast(ok ? 'Copied' : 'Copy failed');
      } catch (_) { toast('Copy failed'); }
    }
    // toast
    let toastEl, toastTimer;
    function toast(msg){
      if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'copy-toast'; toastEl.setAttribute('role', 'status'); document.body.appendChild(toastEl); }
      toastEl.textContent = msg;
      requestAnimationFrame(() => toastEl.classList.add('show'));
      clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1400);
    }

    // text builders (read live state)
    // copy uses the FULL title (keeps the "[Instrumental]" suffix) — disp() strips it for display only
    const trackName = (ai, ti) => { const a = ALB[ai], t = a && a.tracks && a.tracks[ti]; return t ? t.title : ''; };
    const albumName = ai => { const a = ALB[ai]; return a ? a.title : ''; };
    function albumDetail(ai){
      const a = ALB[ai]; if (!a) return '';
      const date = fmtDate(a.date || a.year) || '';
      const lines = (a.tracks || []).map((t, i) => `${t.track != null && t.track !== '' ? t.track : (i + 1)}. ${t.title}`);
      return [a.title, date, '', ...lines].join('\n').replace(/\n{3,}/g, '\n\n');
    }

    // resolve a DOM node to a copy target
    function resolve(el){
      if (!el || !el.closest) return null;
      const trk = el.closest('.trk');
      if (trk && trk.dataset.ai != null) return { kind: 'track', ai: +trk.dataset.ai, ti: +trk.dataset.ti };
      const card = el.closest('.alb-card');
      if (card && card.dataset.ai != null && !card.classList.contains('skel')) return { kind: 'album', ai: +card.dataset.ai };
      const qi2 = el.closest('#queue-list .q-item, #q-history .q-item');
      if (qi2 && qi2.dataset.i != null && queue[+qi2.dataset.i]) { const q = queue[+qi2.dataset.i]; return { kind: 'track', ai: q.ai, ti: q.ti }; }
      // #np-hero is deliberately NOT here: the big cover is a swipe surface first (queue up/down),
      // and arming the 450ms long-press there let a slow swipe pop the menu mid-gesture and eat
      // the drag. The same track menu stays available on the title row (.np-nowinfo) and the
      // mini-player bar.
      if (el.closest('#q-now, #np-view-player .np-nowinfo, #np-bar')) { const q = queue[qi]; if (q) return { kind: 'track', ai: q.ai, ti: q.ti }; }
      if (view === 'album' && openAlbum >= 0 && el.closest('#album-view')) return { kind: 'album', ai: openAlbum, inAlbumView: true };
      return null;
    }
    function itemsFor(t){
      if (!t || !ALB[t.ai]) return [];
      if (t.kind === 'track') return [{ label: 'Copy Name', run: () => copyText(trackName(t.ai, t.ti)) }];
      if (t.inAlbumView) return [
        { label: 'Copy album name', run: () => copyText(albumName(t.ai)) },
        { label: 'Copy album detail', run: () => copyText(albumDetail(t.ai)) },
      ];
      return [{ label: 'Copy Name', run: () => copyText(albumName(t.ai)) }];
    }

    // menu element
    let menuEl, autoTimer = null;
    function hideMenu(){
      if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
      if (menuEl && !menuEl.hidden) { menuEl.hidden = true; menuEl.innerHTML = ''; menuEl._items = null; }
    }
    function showMenu(x, y, items, viaTouch){
      if (!items.length) return;
      if (!menuEl) { menuEl = document.createElement('div'); menuEl.className = 'ctx-menu'; menuEl.setAttribute('role', 'menu'); menuEl.hidden = true; document.body.appendChild(menuEl); }
      menuEl._items = items;
      menuEl.innerHTML = items.map((it, i) => `<button class="ctx-item" type="button" role="menuitem" data-i="${i}">${esc(it.label)}</button>`).join('');
      // measure while invisible, position, THEN reveal — so it never paints at the wrong spot first
      menuEl.style.visibility = 'hidden';
      menuEl.hidden = false;
      const mw = menuEl.offsetWidth, mh = menuEl.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
      // touch opens the menu just above the finger (with a gap) so a straight lift dismisses and you
      // must drag onto an item to pick it; mouse opens at the cursor.
      let px = viaTouch ? (x - mw / 2) : x;
      let py = viaTouch ? (y - mh - 14 >= 8 ? y - mh - 14 : y + 14) : y;
      menuEl.style.left = Math.max(8, Math.min(px, vw - mw - 8)) + 'px';
      menuEl.style.top  = Math.max(8, Math.min(py, vh - mh - 8)) + 'px';
      menuEl.style.visibility = '';
      if (!viaTouch) {                                   // mouse/keyboard: focus + auto-dismiss after 5s
        const first = menuEl.querySelector('.ctx-item'); if (first) first.focus();
        autoTimer = setTimeout(hideMenu, 5000);
      }
    }
    // highlight the item under a point while dragging; return it
    function itemAt(x, y){
      if (!menuEl || menuEl.hidden) return null;
      const el = document.elementFromPoint(x, y), it = el && el.closest ? el.closest('.ctx-item') : null;
      menuEl.querySelectorAll('.ctx-item').forEach(b => b.classList.toggle('active', b === it));
      return it;
    }
    function runItem(it){
      const items = menuEl && menuEl._items, idx = it ? +it.dataset.i : -1;
      hideMenu();
      if (items && idx >= 0 && items[idx]) items[idx].run();
    }

    // track the pointer type so a touch long-press (which ALSO fires contextmenu on Android / device
    // emulation) doesn't double-trigger the menu — the touch flow owns it there.
    let lastTouch = false;
    document.addEventListener('pointerdown', e => { lastTouch = e.pointerType === 'touch'; }, true);

    // right-click (mouse) — click an item; auto-dismisses after 5s
    document.addEventListener('contextmenu', e => {
      if (lastTouch || lpOpen) {                    // touch long-press handles its own menu
        if (itemsFor(resolve(e.target)).length) e.preventDefault();   // still suppress the native menu
        return;
      }
      const items = itemsFor(resolve(e.target));
      if (!items.length) { hideMenu(); return; }   // let the native menu show elsewhere
      e.preventDefault();
      showMenu(e.clientX, e.clientY, items, false);
    });

    // long-press (touch) — hold to open, drag onto an item, lift to choose (lift with nothing under
    // the finger just dismisses). The menu lives only for the duration of the hold.
    let lpTimer = null, lpXY = null, lpOpen = false, suppressTap = false;
    const clearLP = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } lpXY = null; };
    document.addEventListener('touchstart', e => {
      clearLP();
      if (lpOpen) { lpOpen = false; hideMenu(); }
      if (e.touches.length !== 1) return;
      const items = itemsFor(resolve(e.target));
      if (!items.length) return;
      const tch = e.touches[0]; lpXY = { x: tch.clientX, y: tch.clientY };
      lpTimer = setTimeout(() => {
        lpTimer = null; lpOpen = true; suppressTap = true;
        if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
        showMenu(lpXY.x, lpXY.y, items, true);
      }, 450);
    }, { passive: true });
    document.addEventListener('touchmove', e => {
      if (lpOpen) { if (e.cancelable) e.preventDefault(); const tch = e.touches[0]; if (tch) itemAt(tch.clientX, tch.clientY); return; }
      if (!lpXY) return;
      const tch = e.touches[0];
      if (Math.abs(tch.clientX - lpXY.x) > 10 || Math.abs(tch.clientY - lpXY.y) > 10) clearLP();
    }, { passive: false });   // non-passive so scroll is locked while dragging in the menu
    document.addEventListener('touchend', e => {
      if (lpOpen) {
        lpOpen = false;
        const tch = e.changedTouches && e.changedTouches[0];
        const el = tch ? document.elementFromPoint(tch.clientX, tch.clientY) : null;
        runItem(el && el.closest ? el.closest('.ctx-item') : null);
        return;
      }
      clearLP();
    }, { passive: true });
    document.addEventListener('touchcancel', () => { clearLP(); if (lpOpen) { lpOpen = false; hideMenu(); } }, { passive: true });
    // swallow the click/tap that fires right after a long-press so it doesn't play/open
    document.addEventListener('click', e => {
      if (suppressTap) { suppressTap = false; e.stopPropagation(); e.preventDefault(); }
    }, true);

    // menu interactions (mouse) + dismissal
    document.addEventListener('click', e => {
      if (!menuEl || menuEl.hidden) return;
      const it = e.target.closest('.ctx-item');
      if (it) { runItem(it); return; }
      if (!e.target.closest('.ctx-menu')) hideMenu();
    });
    // don't let incidental scroll (iOS URL-bar animation, momentum) dismiss the touch menu mid-hold
    window.addEventListener('scroll', () => { if (!lpOpen) hideMenu(); }, true);
    window.addEventListener('resize', () => { if (!lpOpen) hideMenu(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') hideMenu(); });

    // Shareable link for social previews. In production catalog-build injects share_slug and emits
    // a static /yura/a/<slug> (and /yura/t/<slug>/<ti>) page carrying the album cover as og:image,
    // which then redirects into the player. Falls back to the deep-link hash URL when no slug (dev).
    function shareUrl(ai, ti) {
      const a = ALB[ai]; if (!a) return location.href;
      if (a.share_slug) return location.origin + '/yura/' + (ti == null ? 'a/' + a.share_slug : 't/' + a.share_slug + '/' + (ti + 1));
      return location.origin + location.pathname + (ti == null ? '#a=' + ai : '#np=' + ai + '.' + ti);
    }

    // inline copy buttons + click-to-copy the album name (album view; capture so it beats play)
    albumView.addEventListener('click', e => {
      if (e.target.closest('#share-album')) { e.preventDefault(); e.stopPropagation(); copyText(shareUrl(openAlbum)); return; }
      const cb = e.target.closest('.copy-inline');
      if (cb) {
        e.preventDefault(); e.stopPropagation();
        if (cb.dataset.copy === 'album') copyText(albumName(openAlbum));
        else { const trk = cb.closest('.trk'); if (trk) copyText(trackName(+trk.dataset.ai, +trk.dataset.ti)); }
        return;
      }
      if (hoverCapable && e.target.closest('.ah-title')) { e.stopPropagation(); copyText(albumName(openAlbum)); }
    }, true);

    // Now-playing kebab → "Share" → copy a link to the current track (album cover preview)
    document.getElementById('np-menu-share')?.addEventListener('click', () => {
      const q = queue[qi]; if (q) copyText(shareUrl(q.ai, q.ti)); else toast('Nothing playing');
    });

    // "Copy lyrics" — grab the whole lyric of the currently-shown language from the now-playing view
    document.addEventListener('click', e => {
      const btn = e.target.closest('.np-lyrics-copy');
      if (!btn) return;
      e.preventDefault(); e.stopPropagation();
      const rec = lyricsRec(), blk = rec && rec[curLang];
      const text = blk && blk.lines ? blk.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() : '';
      if (text) copyText(text); else toast('No lyrics to copy');
    }, true);
  })();

  /* ── Stay current across deploys ──
     A service-worker update may take control while the page is open. Do not force a reload here:
     that creates a visible second boot (and can discard a paused player). The worker is
     network-first for navigations, catalogues, and code, so the next normal navigation/app launch
     receives the new shell without a flash. */
  if ('serviceWorker' in navigator) {
    const sw = navigator.serviceWorker;
    // Never trigger a worker update swap during an active listening session.
    const check = () => {
      if (wantPlay) return;
      sw.getRegistration().then(r => r && r.update()).catch(() => {});
    };
    setInterval(check, 30 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  }
})();
