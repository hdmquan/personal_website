const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const playerSrc = fs.readFileSync('src/assets/js/player.js', 'utf8');
const a = playerSrc.indexOf('  /* Hidden maintainer controls on the build stamp');
const b = playerSrc.indexOf("  window.addEventListener('pagehide'", a);
assert(a >= 0 && b > a, 'build stamp handler block exists');
const handlerCode = playerSrc.slice(a, b);

const listeners = {};
let now = 10000;
let reloads = 0;
const toasts = [];
const store = new Map();
const timers = new Map();
let timerId = 0;
const verEl = { addEventListener(type, fn) { (listeners[type] ||= []).push(fn); } };
const ctx = {
  document: {
    getElementById: id => (id === 'set-ver' ? verEl : null),
    createElement: () => ({ click() {}, remove() {}, set href(v) {}, set download(v) {} }),
    body: { appendChild() {} },
  },
  navigator: { userAgent: 'test' },
  window: { matchMedia: () => ({ matches: false }) },
  localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
  location: { reload() { reloads++; } },
  URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
  Blob: function () {},
  setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, at: now + ms }); return id; },
  clearTimeout: id => timers.delete(id),
  Date: { now: () => now },
  playbackLog: [],
  recordPlayback() {},
  toast: msg => toasts.push(msg),
};
vm.createContext(ctx);
vm.runInContext(handlerCode, ctx);

function fire(type, event = {}) { (listeners[type] || []).forEach(fn => fn(event)); }
function advance(ms) {
  const target = now + ms;
  for (;;) {
    const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((x, y) => x[1].at - y[1].at)[0];
    if (!due) break;
    timers.delete(due[0]);
    now = due[1].at;
    due[1].fn();
  }
  now = target;
}

for (let i = 0; i < 4; i++) { fire('click', {}); advance(100); }
assert.equal(store.get('yura-next-ui'), undefined, 'four taps do not toggle');
assert.equal(reloads, 0, 'four taps do not reload');

fire('click', {});
advance(400);
assert.equal(store.get('yura-next-ui'), '1', 'five taps enable next UI');
assert.equal(reloads, 1, 'toggle reloads the page');
assert.match(toasts.at(-1), /new UI/);

now += 5000;
for (let i = 0; i < 5; i++) { fire('click', {}); advance(80); }
advance(400);
assert.equal(store.get('yura-next-ui'), '0', 'five taps again disables next UI');
assert.equal(reloads, 2);

now += 5000;
fire('pointerdown');
advance(950);
fire('pointerup');
fire('click', {});
assert.equal(store.get('yura-next-ui'), '0', 'long-press does not toggle UI');

const classicHtml = fs.readFileSync('src/yura.html', 'utf8');
const nextHtml = fs.readFileSync('src/yura-next.html', 'utf8');
assert(!classicHtml.includes('rel="stylesheet" href="/assets/css/yura-next.css"'), 'classic shell does not load next CSS');
assert(classicHtml.includes('<template id="yura-classic-scripts">'), 'classic scripts stay inert until boot');

const required = [
  'yura-page', 'yura-hero', 'shelf', 'album-view', 'album-head', 'track-list', 'stat-line',
  'shelf-controls', 'search', 'search-clear', 'year-grid', 'home-btn', 'back-btn', 'top-btn',
  'kb-hint', 'set-ver', 'settings-pop', 'filter-btn', 'filter-pop', 'sort-btn', 'sort-pop',
  'np-bar', 'np-cover', 'np-title', 'np-meta', 'np-seek', 'np-seek-fill', 'np-seek-thumb',
  'np-seek-buf', 'np-seek-tip', 'np-play', 'np-prev', 'np-next', 'np-shuffle', 'np-mute', 'np-vol-slider',
];
for (const [label, html] of [['classic', classicHtml], ['next', nextHtml]]) {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  const missing = [...required].filter(id => !ids.has(id));
  assert.deepEqual(missing, [], `${label} shell missing player.js IDs: ${missing.join(', ')}`);
}

const baseCss = fs.readFileSync('src/assets/css/yura.css', 'utf8');
const blanketIdx = baseCss.indexOf('#queue-panel *, #yura-page * { overscroll-behavior: none; }');
const overrideIdx = baseCss.indexOf('#queue-panel .np-queue-scroll *,');
assert(blanketIdx >= 0 && overrideIdx > blanketIdx, 'queue scroll descendants reset overscroll-behavior after blanket rule');

console.log('Yura UI toggle and shell contract checks passed');
