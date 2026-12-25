// Service worker contract tests:
// - NEVER intercepts <audio> (live or saved) or page fetch() downloads
// - activate preserves SAVED + AUTO audio caches and non-yura (timer) caches
// - offline navigation on any /yura deep link falls back to the cached '/yura/' shell
// - non-yura same-origin routes and non-R2 images are never intercepted
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const SW_SRC = fs.readFileSync(process.env.SW_FILE || 'src/sw.js', 'utf8');
const ORIGIN = 'https://site.test';
const R2_SONG = 'https://pub-35c05111c2ae48c18bfe65c07895af75.r2.dev/audio/A/1.mp3';
const WORKER_SONG = 'https://worker.test/audio/A/1.mp3';

function makeEnv() {
  const stores = new Map();
  const listeners = {};
  const netCalls = [];
  let offline = false;
  const toUrl = x => (typeof x === 'string' ? new URL(x, ORIGIN).href : new URL(x.url, ORIGIN).href);

  const open = async name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      async match(req) { const hit = m.get(toUrl(req)); return hit ? hit.clone() : undefined; },
      async put(req, res) { m.set(toUrl(req), res.clone()); },
      async delete(req) { return m.delete(toUrl(req)); },
      async keys() { return [...m.keys()].map(url => ({ url })); },
      async add(url) {
        const key = toUrl(url);
        const body = url === '/yura/' ? '<html>YURA_OFFLINE_SHELL</html>' : 'asset:' + url;
        m.set(key, new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' } }));
      },
    };
  };

  const caches = {
    open,
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(req) {
      for (const m of stores.values()) { const hit = m.get(toUrl(req)); if (hit) return hit.clone(); }
      return undefined;
    },
  };

  const self = {
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    skipWaiting() {}, clients: { claim: async () => {} },
  };

  const fakeFetch = async req => {
    const u = toUrl(req);
    netCalls.push(u);
    if (offline) throw new Error('offline');
    return new Response('<html>NETWORK:' + u + '</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
  };

  const ctx = {
    self, caches, location: { origin: ORIGIN },
    fetch: fakeFetch, Response, Headers, URL, Promise, setTimeout, clearTimeout, console,
  };
  vm.createContext(ctx);
  vm.runInContext(SW_SRC, ctx);

  async function emit(type, ev) {
    const waits = [];
    ev.waitUntil = p => { waits.push(Promise.resolve(p)); };
    for (const fn of listeners[type] || []) fn(ev);
    await Promise.all(waits);
  }
  async function fetchEvent(reqInit) {
    const req = { method: 'GET', mode: 'no-cors', destination: '', headers: new Headers(), ...reqInit };
    let responded = false, responseP = null;
    await emit('fetch', {
      request: req,
      respondWith(p) { responded = true; responseP = Promise.resolve(p); },
    });
    return { responded, response: responded ? await responseP : null };
  }
  return { stores, netCalls, emit, fetchEvent, open, setOffline: v => { offline = v; } };
}

async function run() {
  const env = makeEnv();
  env.stores.set('accountability-timer-v12', new Map());
  env.stores.set('fa-audio-auto-v1', new Map());
  env.stores.set('fa-shell-v2', new Map());
  await (await env.open('fa-audio-saved-v1')).put(WORKER_SONG, new Response('saved-bytes'));
  await env.emit('activate', {});

  assert(env.stores.has('accountability-timer-v12'), 'activate never deletes timer PWA caches');
  assert(env.stores.has('fa-audio-saved-v1'), 'activate preserves explicit downloads');
  assert(env.stores.has('fa-audio-auto-v1'), 'activate preserves legacy auto-cached audio so files remain playable');
  assert(!env.stores.has('fa-shell-v2'), 'stale shell caches are purged');

  // Seed shell precache for offline fallback tests.
  await env.emit('install', {});

  // Audio requests — cached or not, no-cors or cors — are NEVER intercepted by the SW.
  for (const init of [
    { url: R2_SONG, mode: 'no-cors', destination: 'audio', headers: new Headers({ Range: 'bytes=0-' }) },
    { url: WORKER_SONG, mode: 'cors', destination: 'audio', headers: new Headers({ Range: 'bytes=0-' }) },
  ]) {
    const r = await env.fetchEvent(init);
    assert.equal(r.responded, false, `SW never respondWith's audio request ${init.url}`);
  }
  const dl = await env.fetchEvent({ url: WORKER_SONG, mode: 'cors', destination: '' });
  assert.equal(dl.responded, false, 'page fetch() downloads bypass the SW entirely');
  assert.equal(env.netCalls.length, 0, 'SW issues zero proxy fetches for audio/downloads');

  // Offline deep-link navigation (/yura/t/... never directly cached) → cached '/yura/' shell, not error page.
  env.setOffline(true);
  const deepLink = await env.fetchEvent({ url: 'https://site.test/yura/t/aqua-forest/1', mode: 'navigate', destination: 'document' });
  assert.equal(deepLink.responded, true, 'offline deep link is handled by SW');
  assert((await deepLink.response.text()).includes('YURA_OFFLINE_SHELL'), 'offline deep link falls back to cached /yura/ shell');

  const rootNav = await env.fetchEvent({ url: 'https://site.test/yura/', mode: 'navigate', destination: 'document' });
  assert((await rootNav.response.text()).includes('YURA_OFFLINE_SHELL'), 'offline /yura/ serves cached shell');

  // Non-yura routes are untouched even offline.
  for (const u of ['https://site.test/', 'https://site.test/timer/', 'https://site.test/blog/post/', 'https://site.test/assets/css/blog.css']) {
    const r = await env.fetchEvent({ url: u, mode: 'navigate', destination: 'document' });
    assert.equal(r.responded, false, `unrelated route ${u} is untouched by the SW`);
  }

  // Online deep link still prefers fresh network response.
  env.setOffline(false);
  const onlineDeep = await env.fetchEvent({ url: 'https://site.test/yura/t/aqua-forest/1', mode: 'navigate', destination: 'document' });
  assert((await onlineDeep.response.text()).includes('NETWORK:'), 'online navigation still fetches fresh HTML');

  console.log('Service worker audio-handoff, cache-preservation and offline-fallback checks passed');
}

run().catch(err => { console.error(err); process.exitCode = 1; });
