/* Boots either the classic or next Yura shell at /yura/ based on the local boolean
   localStorage['yura-next-ui'] (toggled by 5 taps on the Settings build stamp in player.js).
   Player external scripts live inside <template> in the classic HTML so this loader executes
   the chosen shell's scripts in exact document order — never twice, never before its DOM. */
(function () {
  var KEY = 'yura-next-ui';

  function enabled() {
    try { return localStorage.getItem(KEY) === '1'; } catch (e) { return false; }
  }

  function runScripts(list, done) {
    var i = 0;
    function next() {
      if (i >= list.length) { done(); return; }
      var old = list[i++];
      var s = document.createElement('script');
      for (var a = 0; a < old.attributes.length; a++) {
        var attr = old.attributes[a];
        s.setAttribute(attr.name, attr.value);
      }
      if (old.src) {
        s.onload = next;
        s.onerror = next;
      } else {
        s.textContent = old.textContent || '';
      }
      document.body.appendChild(s);
      if (!old.src) next();
    }
    next();
  }

  var classicTpl = document.getElementById('yura-classic-scripts');
  var classicScripts = classicTpl
    ? Array.prototype.slice.call(classicTpl.content.querySelectorAll('script'))
    : [];
  function runClassic() {
    document.documentElement.classList.remove('yn-next-pending');
    runScripts(classicScripts, function () {
      if (classicTpl && classicTpl.parentNode) classicTpl.parentNode.removeChild(classicTpl);
    });
  }

  if (!enabled()) { runClassic(); return; }

  fetch('/assets/yura/next-shell.html', { cache: 'no-cache', credentials: 'same-origin' })
    .then(function (res) {
      if (!res.ok) throw new Error('next shell HTTP ' + res.status);
      return res.text();
    })
    .then(function (html) {
      var doc = new DOMParser().parseFromString(html, 'text/html');
      document.title = doc.title || document.title;
      document.documentElement.lang = doc.documentElement.lang || 'en';
      document.documentElement.className = (doc.documentElement.className + ' yn-next-pending').trim();

      Array.prototype.slice.call(document.head.querySelectorAll(
        'link[rel="stylesheet"], link[rel="preconnect"], link[rel="preload"]'
      )).forEach(function (el) { el.parentNode.removeChild(el); });
      Array.prototype.slice.call(doc.head.querySelectorAll(
        'link[rel="stylesheet"], link[rel="preconnect"], link[rel="preload"]'
      )).forEach(function (el) { document.head.appendChild(document.importNode(el, true)); });

      var scripts = Array.prototype.slice.call(doc.body.querySelectorAll('script'));
      scripts.forEach(function (el) { el.parentNode.removeChild(el); });
      document.body.className = doc.body.className;
      document.body.innerHTML = doc.body.innerHTML;

      runScripts(scripts, function () {
        document.documentElement.classList.remove('yn-next-pending');
      });
    })
    .catch(function (err) {
      console.warn('[yura] next shell unavailable, falling back to classic:', err);
      runClassic();
    });
})();
