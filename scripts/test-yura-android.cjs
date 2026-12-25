// Android + offline regressions against production player.js slices:
// - native non-CORS R2 streaming online, stable OS MediaSession playbackState, memoized MediaMetadata
// - offline playback from blob: URLs out of either cache bucket (SAVED or legacy AUTO), by pathname
// - restored position on local blob, clean stop (no infinite buffering) for uncached offline tracks
// - media error offline recovers from local cache automatically
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('src/assets/js/player.js', 'utf8');

function section(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert(a >= 0 && b > a, `player boundary exists: ${start}`);
  return source.slice(a, b);
}
const makeEl = () => ({
  style: { removeProperty() {}, setProperty() {} },
  classList: { add() {}, remove() {}, toggle() {} },
  dataset: {}, title: '', textContent: '', src: '',
  setAttribute() {}, prepend() {}, addEventListener() {}, remove() {},
  querySelector: () => makeEl(),
});
function makeCaches(seed) {
  const stores = new Map(Object.entries(seed).map(([name, entries]) => [
    name, new Map(Object.entries(entries)),
  ]));
  const toUrl = x => (typeof x === 'string' ? x : x.url);
  return {
    stores,
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const m = stores.get(name);
      return {
        async match(req) { const r = m.get(toUrl(req)); return r ? r.clone() : undefined; },
        async put(req, res) { m.set(toUrl(req), res.clone()); },
        async keys() { return [...m.keys()].map(url => ({ url })); },
      };
    },
  };
}

async function testNativeStreaming() {
  const R2_URL = 'https://pub-35c05111c2ae48c18bfe65c07895af75.r2.dev/audio/A/1.mp3';
  const metadataInits = [], actions = {};
  let mediaSessionPlaybackState = 'paused';
  const audio = {
    src: '', crossOrigin: null, preload: 'none', volume: 0.85, muted: false,
    paused: true, ended: false, seeking: false, currentTime: 0, readyState: 0, duration: NaN,
    addEventListener() {}, load() {}, pause() { this.paused = true; },
    play() { this.paused = false; return Promise.resolve(); },
    removeAttribute(n) { if (n === 'crossorigin') this.crossOrigin = null; if (n === 'src') this.src = ''; },
  };
  const ms = {
    get playbackState() { return mediaSessionPlaybackState; },
    set playbackState(v) { mediaSessionPlaybackState = v; },
    metadata: null, setPositionState() {},
    setActionHandler(action, fn) { if (fn) actions[action] = fn; },
  };
  class FakeMetadata { constructor(d) { metadataInits.push(d); } }
  const el = makeEl();
  const c = {
    ART: { name: '葉月ゆら', mediaArtist: '葉月ゆら' },
    ALB: [{ title: 'Album A', album: 'Album A', year: 2024, cover_url: 'https://r2/cover.avif',
      tracks: [{ title: 'Track 1', track: '01', instrumental: false, url: R2_URL, dur: 120 }] }],
    queue: [{ ai: 0, ti: 0 }], qi: 0, excludeInst: false, shuffle: false,
    audio, navigator: { onLine: true, mediaSession: ms },
    MediaMetadata: FakeMetadata, document: { getElementById: () => el, createElement: () => el, title: '' },
    $: () => el,
    window: { Scrobbler: null }, npBar: makeEl(), npPlay: makeEl(),
    npTitleIn: makeEl(), npTitle: makeEl(), npMeta: makeEl(), npCover: makeEl(),
    npFill: makeEl(), npThumb: makeEl(), npSeek: makeEl(), npBuf: makeEl(),
    DEFAULT_TITLE: 'Yura Archive', playbackState: 'paused', wantPlay: false, sourceLoading: false,
    interrupted: false, seeking: false, playFailures: 0, stallRecoveries: 0, fatalRetried: false,
    interruptResumeSpent: false, holdRetries: 0, lastCT: -1, lastCTAt: 0, playGeneration: 0,
    pendingSeek: null, curDur: 0, endHandled: false, npScreen: false, scrobbleMeta: null,
    sleepEndOfTrack: false, loopMode: 0, lastReloadAt: 0, cacheFallbackDone: false,
    recordPlayback() {}, saveNowPlaying() {}, saveSettings() {},
    activateOSAudio() {}, highlightPlaying() {}, renderQueue() {}, applyMarquee() {},
    renderLyrics() {}, renderInfo() {}, writeRoute() {},
    ensureAlbumLyrics() {}, archiveTitle: a => a.title, disp: t => t.title, fmt: s => String(s),
    clearPlayRetry() {}, clearPlayAttemptTimer() {}, clearInterruptResume() {}, clearHoldRetry() {},
    pruneInstFromQueue() {}, stopPlayback() {}, toast() {}, syncQFoot() {},
    next() { c.nextCalls = (c.nextCalls || 0) + 1; },
    cancelPlayAttempt() { c.playGeneration++; },
    requestPlayback() { if (c.wantPlay && audio.paused) audio.play(); },
    playCachedTrack() { throw new Error('online uncached track must not use cache'); },
    shouldUseLocalCopy() { return false; },
    setAudioSrc(u) { if (u) audio.src = u; else audio.removeAttribute('src'); },
    srcToken: 0,
  };
  vm.createContext(c);
  vm.runInContext(section('  function setPlaybackState(', '  // Source changes on iOS'), c);
  vm.runInContext(section('  function setPct(', '  function highlightPlaying('), c);
  vm.runInContext(section('  function applyDirectSource(', '  function applyBlobPlayback('), c);
  vm.runInContext(section('  function loadCurrent(', '  function stopPlayback('), c);
  vm.runInContext(section('  function handleEnd(', "  audio.addEventListener('ended',"), c);
  c.updatePositionState = () => {};
  c.applySeek = () => {}; c.pausePlayback = () => { c.wantPlay = false; }; c.resumePlayback = () => {};
  c.markInterrupted = () => {}; c.prev = () => {};
  vm.runInContext(section('  let lastMetaKey', '  // Publish metadata and handlers'), c);
  vm.runInContext(section('  function reassertMediaSession(', '  // Resume only when returning'), c);

  vm.runInContext('loadCurrent(true, 0)', c);
  assert.equal(audio.src, R2_URL, 'loadCurrent streams the direct R2 URL for uncached online track');
  assert.equal(audio.crossOrigin, null, 'loadCurrent never sets crossOrigin on the <audio> element');
  assert.equal(ms.playbackState, 'playing', 'OS media session reports playing during initial load');

  c.setPlaybackState('playing');
  c.reassertMediaSession();
  c.reassertMediaSession();
  assert.equal(metadataInits.length, 1, 'MediaMetadata is memoized per track');

  c.setPlaybackState('buffering');
  assert.equal(ms.playbackState, 'playing', 'buffering never tells Android playback paused');
  c.endHandled = false; c.sleepEndOfTrack = false; c.loopMode = 0; c.nextCalls = 0;
  c.handleEnd();
  assert.equal(c.nextCalls, 1, 'handleEnd advances the queue once');
  assert.equal(ms.playbackState, 'playing', 'track boundary never announces paused to Android');
}

async function testOfflineCachePlayback() {
  const R2_A = 'https://pub-xxx.r2.dev/audio/Album%20A/01.mp3';
  const R2_B = 'https://pub-xxx.r2.dev/audio/Album%20B/02.mp3';
  const R2_C = 'https://pub-xxx.r2.dev/audio/Album%20A/uncached.mp3';
  const W_A = 'https://worker.test/audio/Album%20A/01.mp3';
  const W_B = 'https://worker.test/audio/Album%20B/02.mp3';

  const cachesMock = makeCaches({
    'fa-audio-saved-v1': { [W_A]: new Response('saved-a-bytes', { headers: { 'Content-Type': 'audio/mpeg' } }) },
    'fa-audio-auto-v1': { [W_B]: new Response('auto-b-bytes', { headers: { 'Content-Type': 'audio/mpeg' } }) },
  });
  const audioHandlers = {};
  let playCount = 0, loads = 0, fetchCalls = 0;
  const toastMsgs = [];
  const audio = {
    src: '', crossOrigin: null, preload: 'none', volume: 0.85, muted: false,
    paused: true, ended: false, seeking: false, currentTime: 0, readyState: 0, duration: NaN, error: null,
    addEventListener: (n, fn) => { audioHandlers[n] = fn; },
    load() { loads++; this.paused = true; }, pause() { this.paused = true; },
    play() { this.paused = false; playCount++; return Promise.resolve(); },
    removeAttribute(n) { if (n === 'crossorigin') this.crossOrigin = null; if (n === 'src') this.src = ''; },
  };
  const el = makeEl();
  const ms = { playbackState: 'paused', metadata: null, setPositionState() {}, setActionHandler() {} };
  const c = {
    ART: { name: '葉月ゆら', mediaArtist: '葉月ゆら' },
    ALB: [
      { title: 'Album A', album: 'Album A', year: 2024, cover_url: '', tracks: [
        { title: 'A1', track: '01', url: R2_A, dur: 120 }, { title: 'A2 uncached', track: '02', url: R2_C, dur: 120 },
      ] },
      { title: 'Album B', album: 'Album B', year: 2024, cover_url: '', tracks: [
        { title: 'B2 legacy auto', track: '02', url: R2_B, dur: 120 },
      ] },
    ],
    queue: [{ ai: 0, ti: 0 }, { ai: 0, ti: 1 }, { ai: 1, ti: 0 }], qi: 0, excludeInst: false, shuffle: false,
    audio, caches: cachesMock, openC: name => cachesMock.open(name), URL,
    AUDIO_SAVED: 'fa-audio-saved-v1', AUDIO_AUTO: 'fa-audio-auto-v1',
    navigator: { onLine: false, mediaSession: ms },
    window: { caches: cachesMock, Scrobbler: null },
    document: { getElementById: () => el, createElement: () => el, title: '' },
    $: () => el,
    MediaMetadata: class { constructor() {} },
    npBar: makeEl(), npPlay: makeEl(), npTitleIn: makeEl(), npTitle: makeEl(), npMeta: makeEl(), npCover: makeEl(),
    npFill: makeEl(), npThumb: makeEl(), npSeek: makeEl(), npBuf: makeEl(),
    DEFAULT_TITLE: 'Yura Archive', playbackState: 'idle', wantPlay: false, sourceLoading: false,
    interrupted: false, seeking: false, playFailures: 0, stallRecoveries: 0, fatalRetried: false,
    interruptResumeSpent: false, holdRetries: 0, lastCT: -1, lastCTAt: 0, playGeneration: 0,
    playAttempt: null, playAttemptTimer: null, playRetry: null, pendingSeek: null, curDur: 0,
    endHandled: false, npScreen: false, scrobbleMeta: null, sleepEndOfTrack: false, loopMode: 0,
    lastReloadAt: 0, cacheFallbackDone: false, offlineOK: true,
    recordPlayback() {}, saveNowPlaying() {}, saveSettings() {}, activateOSAudio() {},
    highlightPlaying() {}, renderQueue() {}, applyMarquee() {}, setPct() {}, setBuf() {}, setPlayingUI() {},
    renderLyrics() {}, renderInfo() {}, writeRoute() {}, ensureAlbumLyrics() {}, setMediaSession() {},
    archiveTitle: a => a.title, disp: t => t.title, fmt: s => String(s),
    clearPlayRetry() {}, clearPlayAttemptTimer() {}, clearInterruptResume() {}, clearHoldRetry() {},
    pruneInstFromQueue() {}, stopPlayback() {}, syncQFoot() {}, reassertMediaSession() {},
    toast(m) { toastMsgs.push(m); }, next() {},
    setTimeout: () => 0, clearTimeout() {}, setInterval() {},
    fetch() { fetchCalls++; return Promise.reject(new Error('offline')); },
    MediaMetadata: class { constructor() {} },
    MediaSession: ms,
  };
  c.requestPlayback = () => { if (c.wantPlay && audio.paused) audio.play(); };
  vm.createContext(c);
  vm.runInContext(section('  function cancelPlayAttempt()', '  function markInterrupted('), c);
  vm.runInContext(section('  // ── Local cache playback (blob: URLs) ──', '  // ── End local cache playback ──'), c);
  vm.runInContext(section('  function setPlaybackState(', '  // Source changes on iOS'), c);
  vm.runInContext(section('  function loadCurrent(', '  function stopPlayback('), c);
  vm.runInContext(section('  function resumePlayback(', "  npPlay.addEventListener"), c);
  vm.runInContext(section("  audio.addEventListener('error',", "  audio.addEventListener('loadedmetadata',"), c);
  c.updatePositionState = () => {};
  vm.runInContext(section("  audio.addEventListener('loadedmetadata',", "  audio.addEventListener('timeupdate',"), c);
  const tick = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

  const idx = await vm.runInContext('refreshAudioCacheIndex()', c);
  assert(idx.has('/audio/Album%20A/01.mp3') && idx.has('/audio/Album%20B/02.mp3'));

  // 1) Track cached ONLY in legacy AUDIO_AUTO plays offline via blob URL.
  c.qi = 2;
  vm.runInContext('loadCurrent(true, 0)', c);
  await tick();
  assert(audio.src.startsWith('blob:'), 'legacy AUTO-cached track offline gets a blob: URL');
  assert.equal(audio.crossOrigin, null);
  assert.equal(audio.paused, false, 'cached track actually starts playing offline');
  assert.equal(playCount, 1);
  assert.equal(fetchCalls, 0, 'offline playback performs zero network fetches');

  // 2) Uncached track offline stops cleanly with a message instead of eternal buffering.
  c.qi = 1;
  vm.runInContext('loadCurrent(true, 0)', c);
  await tick();
  assert.equal(c.wantPlay, false);
  assert.equal(c.playbackState, 'paused');
  assert.equal(audio.paused, true);
  assert(toastMsgs.some(m => /offline/i.test(m)), 'uncached offline track explains itself with a toast');

  // 3) Restored position is applied to local blob once metadata loads.
  c.qi = 0;
  vm.runInContext('loadCurrent(false, 42)', c);
  await tick();
  assert(audio.src.startsWith('blob:'), 'SAVED track restores from blob offline');
  assert.equal(audio.paused, true, 'autoplay=false restore stays paused');
  audioHandlers.loadedmetadata();
  assert.equal(audio.currentTime, 42, 'pendingSeek applied to local blob');
  assert.equal(c.pendingSeek, null);

  // 4) Tapping play on a direct-R2 src while offline switches to cached blob and keeps position.
  audio.src = R2_B; audio.paused = true; audio.currentTime = 7; c.qi = 2; c.pendingSeek = null; c.wantPlay = false;
  vm.runInContext('resumePlayback(true)', c);
  await tick();
  assert(audio.src.startsWith('blob:'), 'resume offline swaps direct src to cached blob');
  audioHandlers.loadedmetadata();
  assert.equal(audio.currentTime, 7, 'resume keeps playback position');
  assert.equal(audio.paused, false);

  // 5) Direct <audio> error while offline auto-recovers from cache without user tap.
  audio.src = R2_A; audio.paused = true; audio.currentTime = 0; audio.error = { code: 4 }; c.qi = 0;
  c.wantPlay = true; c.pendingSeek = null; c.sourceLoading = false;
  vm.runInContext('cacheFallbackDone = false', c);
  audioHandlers.error();
  assert.equal(c.playbackState, 'loading', 'offline error hands over to local cache loader, not buffering');
  await tick();
  assert(audio.src.startsWith('blob:'), 'error recovery loads cached blob');
  assert.equal(audio.paused, false, 'error recovery resumes playback offline');

  assert.equal(fetchCalls, 0);
}

(async () => {
  await testNativeStreaming();
  await testOfflineCachePlayback();
  console.log('Android native streaming, MediaSession and offline blob cache checks passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
