/* /yura/wiki/ interactions: client-side search, dark-mode toggle, mobile sidebar.
   No dependencies. Search index is generated at build time at
   /assets/yura-wiki/search-index.json (title, url, excerpt, categories). */
(function () {
  'use strict';

  var ROOT = '/yura/wiki/';
  var INDEX_URL = '/assets/yura-wiki/search-index.json';

  // ── Theme toggle (shares localStorage "theme" with the /yura/ player) ──
  var themeBtn = document.getElementById('wiki-theme-toggle');
  function syncThemeButton() {
    var dark = document.body.classList.contains('dark-mode');
    if (!themeBtn) return;
    themeBtn.textContent = dark ? '☀' : '☾';
    themeBtn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    themeBtn.title = dark ? 'Light theme' : 'Dark theme';
  }
  if (themeBtn) {
    syncThemeButton();
    themeBtn.addEventListener('click', function () {
      var dark = document.body.classList.toggle('dark-mode');
      try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch (e) {}
      syncThemeButton();
    });
  }

  // ── Mobile sidebar ──
  var menuBtn = document.getElementById('wiki-menu-toggle');
  var closeBtn = document.getElementById('wiki-side-close');
  var scrim = document.getElementById('wiki-scrim');
  function setSide(open) {
    document.body.classList.toggle('w-side-open', open);
    if (menuBtn) menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  if (menuBtn) menuBtn.addEventListener('click', function () { setSide(!document.body.classList.contains('w-side-open')); });
  if (closeBtn) closeBtn.addEventListener('click', function () { setSide(false); });
  if (scrim) scrim.addEventListener('click', function () { setSide(false); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') setSide(false);
  });

  // ── Copy link ──
  var copyBtns = document.querySelectorAll('[data-copy-link]');
  Array.prototype.forEach.call(copyBtns, function (btn) {
    btn.addEventListener('click', function () {
      var url = window.location.href;
      var done = function () {
        var old = btn.textContent;
        btn.textContent = 'Copied ✓';
        setTimeout(function () { btn.textContent = old; }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done).catch(function () { window.prompt('Copy this link:', url); });
      } else {
        window.prompt('Copy this link:', url);
      }
    });
  });

  // ── Search ──
  var input = document.getElementById('wiki-search');
  var box = document.getElementById('wiki-search-results');
  if (!input || !box) return;

  var index = null;
  var loading = null;
  var active = -1;
  var results = [];

  function loadIndex() {
    if (index) return Promise.resolve(index);
    if (loading) return loading;
    loading = fetch(INDEX_URL, { credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) { index = Array.isArray(data) ? data : (data.pages || []); return index; })
      .catch(function (err) {
        loading = null;
        box.hidden = false;
        box.innerHTML = '<em>Search index unavailable. <a href="' + ROOT + 'All_pages/">Browse all pages →</a></em>';
        throw err;
      });
    return loading;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function score(item, terms) {
    var t = (item.t || '').toLowerCase();
    var e = (item.e || '').toLowerCase();
    var c = (item.c || []).join(' ').toLowerCase();
    var s = 0;
    for (var i = 0; i < terms.length; i++) {
      var term = terms[i];
      if (!term) continue;
      if (t === term) s += 100;
      else if (t.indexOf(term) === 0) s += 40;
      else if (t.indexOf(term) !== -1) s += 24;
      else if (c.indexOf(term) !== -1) s += 8;
      else if (e.indexOf(term) !== -1) s += 4;
      else return -1;
    }
    // prefer main encyclopedia pages over meta pages on ties
    if (item.k === 'article' || item.k === 'home') s += 3;
    s -= Math.min((item.t || '').length, 60) * 0.02;
    return s;
  }

  function render(q) {
    if (!index) return;
    var terms = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) {
      results = [];
      active = -1;
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    results = index
      .map(function (item) { return { item: item, s: score(item, terms) }; })
      .filter(function (x) { return x.s >= 0; })
      .sort(function (a, b) { return b.s - a.s; })
      .slice(0, 12)
      .map(function (x) { return x.item; });
    active = results.length ? 0 : -1;
    box.hidden = false;
    if (!results.length) {
      box.innerHTML = '<em>No pages match “' + esc(q) + '”. <a href="' + ROOT + 'All_pages/">Browse all pages →</a></em>';
      return;
    }
    box.innerHTML = results.map(function (r, i) {
      return '<a href="' + esc(r.u) + '" data-i="' + i + '"' + (i === 0 ? ' aria-selected="true"' : '') + '>' +
        '<b>' + esc(r.t) + '</b>' +
        (r.c && r.c.length ? '<span><span class="k">' + esc(r.c.join(' · ')) + '</span></span>' : '') +
        (r.e ? '<span>' + esc(r.e) + '</span>' : '') +
        '</a>';
    }).join('');
  }

  function move(delta) {
    if (!results.length) return;
    active = (active + delta + results.length) % results.length;
    var links = box.querySelectorAll('a[data-i]');
    for (var i = 0; i < links.length; i++) {
      links[i].setAttribute('aria-selected', i === active ? 'true' : 'false');
      if (i === active) links[i].scrollIntoView({ block: 'nearest' });
    }
  }

  var timer = null;
  input.addEventListener('input', function () {
    var q = input.value;
    clearTimeout(timer);
    timer = setTimeout(function () {
      loadIndex().then(function () { render(q); }).catch(function () {});
    }, 70);
  });
  input.addEventListener('focus', function () {
    loadIndex().then(function () { if (input.value.trim()) render(input.value); }).catch(function () {});
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') {
      if (active >= 0 && results[active]) { e.preventDefault(); window.location.href = results[active].u; }
    } else if (e.key === 'Escape') {
      box.hidden = true; input.blur();
    }
  });
  box.addEventListener('click', function (e) {
    if (e.target.closest('a')) box.hidden = true;
  });
  document.addEventListener('click', function (e) {
    if (!e.target.closest('.w-search')) box.hidden = true;
  });
  // "/" focuses search (unless typing in a field)
  document.addEventListener('keydown', function (e) {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    var tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (document.activeElement && document.activeElement.isContentEditable)) return;
    e.preventDefault();
    input.focus();
    input.select();
  });
})();
