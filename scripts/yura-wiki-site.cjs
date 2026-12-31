/* Assembles the /yura/wiki/ site from:
     - scripts/yura-wiki/rendered.json  (rendered archive pages, produced by render.cjs)
     - scripts/yura-wiki-specials.cjs   (new pages: Broadcasts, Site & theme, All pages, Files)
   Exposes helpers consumed by src/_data/wiki.js, src/yura-wiki.11ty.js and the
   Eleventy after-build hook. CommonJS, no external dependencies. */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const specials = require('./yura-wiki-specials.cjs');

const ROOT = path.join(__dirname, '..');
const RENDERED_PATH = path.join(__dirname, 'yura-wiki', 'rendered.json');
const SITE_TITLE = 'Yura Hatsuki Wiki';
const SITE_DOMAIN = 'https://alan-huynh.is-a.dev';
const TAGLINE = 'The Hatsuki Yura encyclopedia — restored from the Fandom archive';

const esc = specials.esc;

function kindLabel(kind) {
  return ({
    home: 'Home', article: 'Encyclopedia', project: 'Project page', mediawiki: 'MediaWiki page',
    category: 'Category', special: 'Restoration page', redirect: 'Redirect', files: 'Restoration page',
  })[kind] || 'Page';
}

function outputPathFromUrl(url) {
  let u = String(url || '').replace(/^\/+/, '');
  try { u = decodeURIComponent(u); } catch (e) { /* keep encoded */ }
  const trailingSlash = /\/$/.test(u) || u === '';
  // strip dangerous segments, normalise
  u = u.split('/').filter((seg) => seg && seg !== '.' && seg !== '..').join('/');
  if (trailingSlash || u === '') return u ? `${u}/index.html` : 'index.html';
  return u;
}

function loadRendered() {
  if (!fs.existsSync(RENDERED_PATH)) {
    throw new Error('[yura-wiki] scripts/yura-wiki/rendered.json is missing — run `node scripts/yura-wiki/render.cjs` first.');
  }
  return JSON.parse(fs.readFileSync(RENDERED_PATH, 'utf8'));
}

function buildSite() {
  const rendered = loadRendered();
  const pages = (rendered.pages || []).map((p) => ({ ...p }));
  const categories = (rendered.categories || []).map((c) => ({ ...c }));
  const files = rendered.files || [];

  const catBySlug = new Map();
  const categoryUrls = {};
  categories.forEach((c) => {
    catBySlug.set(c.name, c);
    // normalise URL + output path
    if (!c.url) c.url = `/yura/wiki/Category/${encodeURIComponent(String(c.name).replace(/ /g, '_'))}/`;
    categoryUrls[c.name] = c.url;
  });

  // ── archived pages ──
  const items = [];
  const redirects = [];
  for (const p of pages) {
    if (!p.url) p.url = `/yura/wiki/${encodeURIComponent(p.slug || p.title)}/`;
    if (p.kind === 'redirect' || p.redirect) {
      redirects.push({ ...p, outputPath: outputPathFromUrl(p.url) });
      continue;
    }
    const item = {
      ...p,
      outputPath: p.outputPath || outputPathFromUrl(p.url),
      displayTitle: p.title,
      categories: p.categories || [],
    };
    if (item.kind === 'home') {
      item.url = '/yura/wiki/';
      item.outputPath = 'yura/wiki/index.html';
      item.displayTitle = SITE_TITLE;
    }
    if (item.ns === 4 && item.title.includes(':')) item.displayTitle = item.title.slice(item.title.indexOf(':') + 1);
    if (item.ns === 8 && item.title.includes(':')) item.displayTitle = item.title.slice(item.title.indexOf(':') + 1);
    // MediaWiki source pages: wrap <pre> in <code> so the production HTML minifier keeps the code formatting
    if (item.kind === 'mediawiki') {
      if (!item.html || !item.html.trim()) item.html = '<p><em>This MediaWiki page is empty in the snapshot.</em></p>';
      else item.html = item.html.replace(/<pre([^>]*)>(?!<code>)/g, '<pre$1><code>').replace(/<\/pre>/g, '</code></pre>');
    }
    items.push(item);
  }
  // keep the home page first
  items.sort((a, b) => (a.kind === 'home' ? -1 : 0) - (b.kind === 'home' ? -1 : 0));
  // ensure home exists
  if (!items.some((p) => p.kind === 'home')) {
    const disc = pages.find((p) => p.title === 'Discography');
    items.unshift({
      title: SITE_TITLE, displayTitle: SITE_TITLE, slug: 'home', url: '/yura/wiki/', kind: 'home', ns: 0,
      html: '<p>The restored Yura Hatsuki Wiki.</p>', toc: [], excerpt: TAGLINE, categories: [], outputPath: 'yura/wiki/index.html',
    });
    if (disc) disc.url = '/yura/wiki/Discography/';
  }

  // ── new restoration pages ──
  const broadcasts = specials.broadcastsPage();
  const theme = specials.themePage(rendered);
  const extras = [
    {
      title: 'Broadcasts', displayTitle: 'Broadcasts', slug: 'Broadcasts', url: '/yura/wiki/Broadcasts/', kind: 'special', ns: -1,
      html: broadcasts.html, toc: broadcasts.toc, categories: ['Broadcasts', 'Yura Hatsuki'],
      excerpt: 'Lost media dossier for the 30 December 2010 Niconico Live broadcast lv36185234 — 葉月ゆら × 朽木キリヒト year-end talk. Metadata, context, recovery leads and investigation log.',
      outputPath: 'yura/wiki/Broadcasts/index.html',
    },
    {
      title: 'Yura Hatsuki Wiki: Site & theme', displayTitle: 'Site & theme', slug: 'Site_and_theme', url: '/yura/wiki/Site_and_theme/', kind: 'special', ns: -1,
      html: theme.html, toc: theme.toc, categories: ['Site'],
      excerpt: 'What the Fandom snapshot preserved of the wiki theme: the two 2880×656 background images, MediaWiki:Common.css, the navigation tree and policies — and what was not preserved.',
      outputPath: 'yura/wiki/Site_and_theme/index.html',
    },
  ];
  // new restoration categories (not in the Fandom snapshot)
  categories.push(
    { name: 'Broadcasts', slug: 'Category/Broadcasts', url: '/yura/wiki/Category/Broadcasts/', pages: ['Broadcasts'] },
    { name: 'Site', slug: 'Category/Site', url: '/yura/wiki/Category/Site/', pages: ['Yura Hatsuki Wiki: Site & theme'] }
  );
  categories.forEach((c) => { categoryUrls[c.name] = c.url; });
  // All pages + Files are created first so the All pages index can list every restoration page.
  const allPagesItem = {
    title: 'All pages', displayTitle: 'All pages', slug: 'All_pages', url: '/yura/wiki/All_pages/', kind: 'special', ns: -1,
    html: '', toc: [], categories: [],
    excerpt: 'Index of every page in the restored Yura Hatsuki Wiki: albums, songs, collaborations, project pages, MediaWiki pages and categories.',
    outputPath: 'yura/wiki/All_pages/index.html',
  };
  const filesPageContent = specials.filesPage(files);
  const filesItem = {
    title: 'Files', displayTitle: 'Files', slug: 'Files', url: '/yura/wiki/Files/', kind: 'special', ns: -1,
    html: filesPageContent.html, toc: filesPageContent.toc, categories: [],
    excerpt: 'Gallery of all 185 images and videos preserved from the Yura Hatsuki Wiki — album covers, guest-release art and theme backgrounds.',
    outputPath: 'yura/wiki/Files/index.html',
  };
  extras.push(allPagesItem, filesItem);
  const allPages = specials.allPagesPage(items, categories, extras);
  allPagesItem.html = allPages.html;
  allPagesItem.toc = allPages.toc;
  items.push(...extras);

  // ── category pages ──
  for (const c of categories) {
    if (!c.url) c.url = `/yura/wiki/Category/${encodeURIComponent(c.name)}/`;
    const list = (c.pages || []).slice().sort((a, b) => String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' }));
    const html = `<p>Pages in <b>${esc(c.name)}</b>: ${list.length}.</p>
<ul class="w-index-list" style="columns:2">${list.map((t) => {
      const target = items.find((p) => p.title === t && p.kind !== 'category') || items.find((p) => p.title === t);
      return target ? `<li><a href="${esc(target.url)}">${esc(t)}</a></li>` : `<li>${esc(t)}</li>`;
    }).join('')}</ul>`;
    items.push({
      title: `Category:${c.name}`, displayTitle: `Category: ${c.name}`, slug: c.slug || `Category/${c.name}`, url: c.url, kind: 'category', ns: 14,
      html, toc: [], categories: [], excerpt: `Category page: ${c.name} (${list.length} pages).`,
      outputPath: outputPathFromUrl(c.url),
    });
  }

  // ── breadcrumbs + search index ──
  for (const it of items) {
    it.crumb = buildCrumb(it, categoryUrls);
  }
  const searchItems = items
    .filter((p) => p.kind !== 'category')
    .map((p) => ({
      t: p.displayTitle || p.title,
      u: p.url,
      e: (p.excerpt || '').replace(/\s+/g, ' ').trim().slice(0, 180),
      c: p.kind === 'special' ? ['Restoration page'] : (p.categories || []),
      k: p.kind,
    }));

  // ── sidebar ──
  const navSpecial = [
    { title: 'Home', url: '/yura/wiki/', key: 'home' },
    { title: 'Discography', url: '/yura/wiki/Discography/', key: 'Discography' },
    { title: 'Broadcasts', url: '/yura/wiki/Broadcasts/', key: 'Broadcasts' },
    { title: 'Site & theme', url: '/yura/wiki/Site_and_theme/', key: 'Site_and_theme' },
    { title: 'All pages', url: '/yura/wiki/All_pages/', key: 'All_pages' },
    { title: 'Files', url: '/yura/wiki/Files/', key: 'Files' },
  ];
  if (!items.some((p) => p.url === '/yura/wiki/Discography/')) {
    const d = items.find((p) => p.title === 'Discography');
    if (d) navSpecial[1].url = d.url;
  }
  const discography = (rendered.navigation && Array.isArray(rendered.navigation.discography))
    ? rendered.navigation.discography.filter((y) => y && Array.isArray(y.albums))
    : [];
  const sideCategories = categories.slice().sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({ name: c.name, url: c.url }));

  const site = {
    title: (rendered.site && rendered.site.title) || SITE_TITLE,
    tagline: (rendered.site && rendered.site.tagline) || TAGLINE,
    generated: rendered.generated || new Date().toISOString(),
    domain: SITE_DOMAIN,
    counts: {
      pages: items.filter((p) => p.kind === 'article').length,
      categories: categories.length,
      files: files.length,
      redirects: redirects.length,
    },
  };

  return {
    site,
    pageItems: items,
    redirects,
    searchItems,
    categoryUrls,
    nav: { special: navSpecial, discography, categories: sideCategories },
    rendered,
    files,
  };
}

function buildCrumb(item, categoryUrls) {
  const home = '<a href="/yura/wiki/">Home</a>';
  const sep = '<span class="sep">/</span>';
  const current = (label) => `<span aria-current="page">${esc(label)}</span>`;
  if (item.kind === 'home') return home;
  const label = item.displayTitle || item.title;
  const parts = [home];
  if (item.kind === 'article') {
    const cat = (item.categories || [])[0];
    const catPage = cat && categoryUrls ? categoryUrls[cat] : null;
    if (catPage) parts.push(`<a href="${esc(catPage)}">${esc(cat)}</a>`);
    parts.push(current(label));
  } else if (item.kind === 'category') {
    parts.push('<a href="/yura/wiki/All_pages/#categories">Categories</a>');
    parts.push(current(label));
  } else if (item.kind === 'project') {
    parts.push('<a href="/yura/wiki/All_pages/#project">Project pages</a>');
    parts.push(current(label));
  } else if (item.kind === 'mediawiki') {
    parts.push('<a href="/yura/wiki/All_pages/#mediawiki">MediaWiki pages</a>');
    parts.push(current(label));
  } else {
    parts.push('<a href="/yura/wiki/All_pages/#special">Special pages</a>');
    parts.push(current(label));
  }
  return parts.join(` ${sep} `);
}

// ─────────────────────────────────────────────────────────────
// HTML shell
// ─────────────────────────────────────────────────────────────
function renderToc(toc) {
  if (!toc || toc.length < 2) return '';
  let html = '<nav class="w-toc" aria-label="Contents"><div class="w-toc-title">Contents</div><ol>';
  let depth = 1;
  for (let i = 0; i < toc.length; i++) {
    const lvl = Math.min(Math.max((toc[i].level || 2) - 2, 0), 2) + 1;
    if (i === 0) {
      html += '<li>';
      depth = lvl;
    } else if (lvl > depth) {
      while (depth < lvl) { html += '<ol><li>'; depth++; }
    } else if (lvl === depth) {
      html += '</li><li>';
    } else {
      while (depth > lvl) { html += '</li></ol>'; depth--; }
      html += '</li><li>';
    }
    html += `<a href="#${esc(toc[i].id)}">${esc(toc[i].text)}</a>`;
  }
  while (depth > 1) { html += '</li></ol>'; depth--; }
  html += '</li></ol></nav>';
  return html;
}

function renderSidebar(data, item) {
  const { nav, site } = data;
  const isCurrent = (url) => (url === item.url ? ' aria-current="page"' : '');
  const specialLinks = nav.special.map((l) => {
    let current = '';
    if (l.key === 'home' && item.kind === 'home') current = ' aria-current="page"';
    else if (l.url === item.url) current = ' aria-current="page"';
    else if (l.key === 'Discography' && item.title === 'Discography') current = ' aria-current="page"';
    return `<li><a href="${esc(l.url)}"${current}>${esc(l.title)}</a></li>`;
  }).join('');
  const yearBlocks = nav.discography.map((y) => {
    const containsCurrent = (y.albums || []).some((a) => a && (a.url === item.url || a.title === item.title));
    const albums = (y.albums || []).map((a) => `<li><a href="${esc(a.url)}"${a.url === item.url ? ' aria-current="page"' : ''}>${esc(a.title)}</a></li>`).join('');
    return `<details${containsCurrent ? ' open' : ''}><summary><span>${esc(y.year)}</span></summary><ul>${albums}</ul></details>`;
  }).join('');
  const catLinks = nav.categories.map((c) => `<a href="${esc(c.url)}"${c.url === item.url ? ' aria-current="page"' : ''}>${esc(c.name)}</a>`).join(' ');
  return `<aside class="w-side" id="wiki-side" aria-label="Wiki navigation">
  <button class="w-side-close" id="wiki-side-close" type="button" aria-label="Close navigation">×</button>
  <div class="w-side-card">
    <h2>Wiki</h2>
    <nav aria-label="Wiki"><ul>${specialLinks}</ul></nav>
  </div>
  ${yearBlocks ? `<div class="w-side-card"><h2>Discography</h2><nav aria-label="Discography by year">${yearBlocks}</nav></div>` : ''}
  <div class="w-side-card">
    <h2>Categories</h2>
    <nav class="w-cat-list" aria-label="Categories">${catLinks}</nav>
  </div>
  <p class="w-side-foot">${esc(site.counts.pages)} articles · ${esc(site.counts.files)} files<br>Restored from the Yura Hatsuki Wiki Fandom snapshot (2026-10-01). <a href="/yura/wiki/Site_and_theme/">Site &amp; theme</a></p>
</aside>`;
}

function renderShell(item, data) {
  const { site } = data;
  const isHome = item.kind === 'home';
  const label = item.displayTitle || item.title;
  const pageTitle = isHome ? `${site.title} — ${TAGLINE}` : `${label} — ${site.title}`;
  const desc = (item.excerpt || site.tagline || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const canonical = `${site.domain}${item.url}`;
  const tocHtml = renderToc(item.toc);
  const subBits = [];
  subBits.push(`<span class="gold">${esc(kindLabel(item.kind))}</span>`);
  if (item.categories && item.categories.length) {
    const urls = data.categoryUrls || {};
    subBits.push(item.categories.map((c) => (urls[c]
      ? `<a class="chip" href="${esc(urls[c])}">${esc(c)}</a>`
      : `<span class="chip" title="Category page not in the archive">${esc(c)}</span>`)).join(' '));
  }
  if (['article', 'project', 'mediawiki'].includes(item.kind)) {
    subBits.push(`<span>Restored from the 2026 Fandom snapshot</span>`);
  }
  if (item.kind === 'special') subBits.push('<span>New research</span>');

  const hero = isHome ? `
<div class="w-hero">
  <p class="eyebrow">Restored Fandom archive · 葉月ゆら非公式ウィキ</p>
  <h1 class="w-title" style="margin-bottom:8px">${esc(site.title)}</h1>
  <p style="font-size:17px;max-width:62ch">The Hatsuki Yura encyclopedia: biography, discography, songs, collaborations, and the 2010 Niconico broadcasts. ${esc(site.counts.pages)} articles and ${esc(site.counts.files)} images restored from the original Fandom wiki — plus new research.</p>
  <div class="hero-links">
    <a class="primary" href="${esc((data.nav.special.find((l) => l.key === 'Discography') || {}).url || '/yura/wiki/Discography/')}">Discography →</a>
    <a href="/yura/wiki/Broadcasts/">Broadcasts (2010) →</a>
    <a href="/yura/wiki/All_pages/">All pages</a>
    <a href="/yura/">Open the player</a>
  </div>
</div>
<div class="w-callout">
  <span class="badge">New research</span>
  <p><b>Lost broadcast, 30 December 2010:</b> the night before Comiket 79, Yura and illustrator 朽木キリヒト sat down for a 30-minute year-end talk on Niconico Live (<span class="w-mono">lv36185234</span>). Niconico never archived it and no public recording has surfaced. <a href="/yura/wiki/Broadcasts/">Read the preservation dossier →</a></p>
</div>` : `
<nav class="w-crumb" aria-label="Breadcrumb">${item.crumb || ''}</nav>
<h1 class="w-title${/[一-龯ぁ-んァ-ヶ]/.test(label) ? ' jp' : ''}">${esc(label)}</h1>
<div class="w-sub">${subBits.join('<span>·</span>')}</div>
<div class="w-actions">
  ${item.kind === 'article' ? '<a href="/yura/">Open in player ↗</a>' : ''}
  ${item.kind === 'special' ? '<a href="/yura/wiki/All_pages/">All pages</a>' : ''}
  <a href="/yura/wiki/Site_and_theme/">Site &amp; theme</a>
  <button type="button" data-copy-link>Copy link</button>
</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(pageTitle)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:site_name" content="${esc(site.title)}">
<meta property="og:title" content="${esc(pageTitle)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="${item.kind === 'article' ? 'article' : 'website'}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${site.domain}/assets/icons/yura-512.png">
<meta name="twitter:card" content="summary">
<meta name="theme-color" content="#eae6df" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#191e1a" media="(prefers-color-scheme: dark)">
<link rel="icon" type="image/png" sizes="192x192" href="/assets/icons/yura-192.png">
<link rel="icon" type="image/png" sizes="512x512" href="/assets/icons/yura-512.png">
<link rel="stylesheet" href="/assets/css/yura-wiki.css">
<script>(function(){try{var t=localStorage.getItem('theme');if(t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('pre-dark');}catch(e){}})();</script>
</head>
<body class="wiki-page">
<script>(function(){try{var t=localStorage.getItem('theme');if(t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches))document.body.classList.add('dark-mode');}catch(e){}})();</script>
<a class="skip" href="#content">Skip to content</a>
<header class="w-top">
  <button class="w-menu-btn" id="wiki-menu-toggle" type="button" aria-label="Open navigation" aria-expanded="false" aria-controls="wiki-side">
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>
  </button>
  <a class="w-brand" href="/yura/wiki/" aria-label="${esc(site.title)} — home">
    <span class="w-brand-mark" aria-hidden="true">葉</span>
    <span class="w-brand-text"><b>${esc(site.title)}</b><small>葉月ゆら · restored archive</small></span>
  </a>
  <div class="w-search" role="search">
    <svg class="w-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
    <input type="search" id="wiki-search" placeholder="Search the wiki… (press /)" aria-label="Search the wiki" autocomplete="off" spellcheck="false" enterkeyhint="search">
    <div class="w-search-results" id="wiki-search-results" role="listbox" aria-label="Search results" hidden></div>
  </div>
  <div class="w-top-actions">
    <a class="w-player-link" href="/yura/" title="Open the Yura Archive player">← Player</a>
    <a class="w-hide-sm" href="/yura/wiki/Site_and_theme/" title="Restoration notes and archived theme">Theme</a>
    <button id="wiki-theme-toggle" type="button" aria-label="Toggle dark mode" title="Toggle dark mode">☾</button>
  </div>
</header>
<div class="w-shell">
${renderSidebar(data, item)}
  <main id="content" class="w-main">
${hero}
${tocHtml}
    <article class="w-body">
${item.html || ''}
    </article>
  </main>
</div>
<div class="w-scrim" id="wiki-scrim" aria-hidden="true"></div>
<footer class="w-foot">
  <span><span class="fleuron" aria-hidden="true">✦</span> ${esc(site.title)} — restored ${esc(String(site.generated).slice(0, 10))} from the Yura Hatsuki Wiki Fandom snapshot · fan preservation, not affiliated with Fandom, Niconico or 葉月ゆら.</span>
  <span><a href="/yura/">Player</a> · <a href="/yura/wiki/Broadcasts/">Broadcasts</a> · <a href="/yura/wiki/Site_and_theme/">Theme &amp; restoration</a> · <a href="/yura/wiki/All_pages/">All pages</a></span>
</footer>
<script src="/assets/js/yura-wiki.js" defer></script>
</body>
</html>`;
}

function renderWikiPage(item, data) {
  if (item.kind === 'redirect' || item.redirect) return renderRedirect(item);
  return renderShell(item, data);
}

function renderRedirect(item) {
  const target = item.redirect || '/yura/wiki/';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Redirecting…</title>
<link rel="canonical" href="${SITE_DOMAIN}${esc(target)}">
<meta http-equiv="refresh" content="0; url=${esc(target)}">
<meta name="robots" content="noindex">
</head><body><p>Redirecting to <a href="${esc(target)}">${esc(target)}</a>…</p></body></html>`;
}

// ─────────────────────────────────────────────────────────────
// After-build: redirect files + search index (called from .eleventy.js)
// ─────────────────────────────────────────────────────────────
function afterBuild(outDir) {
  const dir = outDir || 'public';
  try {
    const data = buildSite();
    // redirects (not part of the Eleventy pagination so they stay out of the sitemap)
    for (const r of data.redirects) {
      const file = path.join(dir, r.outputPath);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, renderRedirect(r));
    }
    // The site's HTML minifier dispatches on substrings in the output path, so
    // pages like MediaWiki/Common.css/index.html get CSS-minified by mistake.
    // Re-write those from the unminified template output.
    for (const it of data.pageItems) {
      if (/\.(css|js|json|xml|xsl|webmanifest)(\/|$)/.test(it.outputPath)) {
        const file = path.join(dir, it.outputPath);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, renderShell(it, data));
      }
    }
    // client-side search index
    const idxDir = path.join(dir, 'assets', 'yura-wiki');
    fs.mkdirSync(idxDir, { recursive: true });
    fs.writeFileSync(path.join(idxDir, 'search-index.json'), JSON.stringify(data.searchItems));
    console.log(`[yura-wiki] ${data.pageItems.length} pages rendered, ${data.redirects.length} redirects, ${data.searchItems.length} search entries`);
  } catch (e) {
    console.warn('[yura-wiki] after-build step failed —', e.message);
  }
}

module.exports = { buildSite, renderShell, renderWikiPage, renderRedirect, afterBuild, SITE_DOMAIN };
