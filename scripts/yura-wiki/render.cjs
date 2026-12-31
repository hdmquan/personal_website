#!/usr/bin/env node
/* eslint-disable no-control-regex */
'use strict';

/*
 * Yura Hatsuki Wiki — dependency-free Fandom wikitext renderer.
 *
 * Reads ./data/{pages.json,files.json,latest-wikitext/**,files/**} and writes
 * ./rendered.json plus syncs served assets into ../../src/assets/yura-wiki/.
 *
 * Run: node scripts/yura-wiki/render.cjs
 */

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const SITE_ROOT = path.resolve(ROOT, '../..');
const ASSET_DIR = path.join(SITE_ROOT, 'src', 'assets', 'yura-wiki');
const OUT_FILE = path.join(ROOT, 'rendered.json');

const SITE = {
  title: 'Yura Hatsuki Wiki',
  tagline: 'The Hatsuki Yura encyclopedia — restored from the Fandom archive',
};
const GENERATED = '2026-12-31T00:00:00.000Z';
const HOME_TITLE = 'Yura Hatsuki Wiki';

const TOKEN_RE = /\u0001T(\d+)\u0002/g;
const TOKEN_AT_RE = /^\u0001T(\d+)\u0002/;
const REFS_MARK = '\u0001REFS\u0001';

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: false });

function cmpText(a, b) {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeEntities(s) {
  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–',
    mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
    middot: '·', times: '×', laquo: '«', raquo: '»', copy: '©', reg: '®',
    trade: '™', bull: '•', deg: '°', shy: '', zwj: '', zwnj: '',
  };
  return String(s == null ? '' : s).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (m, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (Number.isFinite(n) && n > 0 && n <= 0x10ffff) {
        try { return String.fromCodePoint(n); } catch (_) { return m; }
      }
      return m;
    }
    const v = named[code.toLowerCase()];
    return v !== undefined ? v : m;
  });
}

function stripHtml(html) {
  return decodeEntities(
    String(html == null ? '' : html)
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/(p|div|li|tr|h[1-6]|figure|figcaption|table|blockquote|aside|section)>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
  ).replace(/\s+/g, ' ').trim();
}

function normTitle(t) {
  return String(t == null ? '' : t)
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normFileTitle(t) {
  return String(t == null ? '' : t)
    .replace(/^(?:file|image)\s*:\s*/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function sanitizeSegment(name) {
  return String(name == null ? '' : name)
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[\/?#%:|<>\[\]{}&]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function urlPath(slug) {
  return '/yura/wiki/' + slug.split('/').map((seg) => encodeURIComponent(seg)).join('/') + '/';
}

function addToken(state, html, block) {
  const idx = state.tokens.length;
  state.tokens.push({ html: String(html), block: !!block });
  return '\u0001T' + idx + '\u0002';
}

function resolveTokens(html, state) {
  let out = String(html == null ? '' : html);
  for (let i = 0; i < 40; i++) {
    let changed = false;
    out = out.replace(TOKEN_RE, (m, n) => {
      const tok = state.tokens[Number(n)];
      if (!tok) return '';
      changed = true;
      return tok.html;
    });
    if (!changed) break;
  }
  return out;
}

function escapeWithTokens(text, state) {
  let out = '';
  let last = 0;
  const re = /\u0001T(\d+)\u0002/g;
  let m;
  while ((m = re.exec(text))) {
    out += escapeHtml(text.slice(last, m.index));
    const tok = state.tokens[Number(m[1])];
    out += tok ? tok.html : '';
    last = re.lastIndex;
  }
  out += escapeHtml(text.slice(last));
  return out;
}

function splitTopLevel(str, sep) {
  const parts = [];
  let cur = '';
  let linkDepth = 0;
  let tmplDepth = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c === '[' && str[i + 1] === '[') { linkDepth++; cur += '[[', i++; continue; }
    if (c === ']' && str[i + 1] === ']') { if (linkDepth > 0) linkDepth--; cur += ']]', i++; continue; }
    if (c === '{' && str[i + 1] === '{') { tmplDepth++; cur += '{{', i++; continue; }
    if (c === '}' && str[i + 1] === '}') { if (tmplDepth > 0) tmplDepth--; cur += '}}', i++; continue; }
    if (c === sep && linkDepth === 0 && tmplDepth === 0) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

function findTopLevelPipe(str) {
  let linkDepth = 0;
  let tmplDepth = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c === '[' && str[i + 1] === '[') { linkDepth++; i++; continue; }
    if (c === ']' && str[i + 1] === ']') { if (linkDepth > 0) linkDepth--; i++; continue; }
    if (c === '{' && str[i + 1] === '{') { tmplDepth++; i++; continue; }
    if (c === '}' && str[i + 1] === '}') { if (tmplDepth > 0) tmplDepth--; i++; continue; }
    if (c === '|' && linkDepth === 0 && tmplDepth === 0) return i;
  }
  return -1;
}

function slugifyHeading(text, ordinal) {
  const ascii = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return ascii || ('section-' + ordinal);
}

function makeUniqueId(base, used) {
  let id = base;
  let n = 2;
  while (used.has(id)) { id = base + '-' + n; n++; }
  used.add(id);
  return id;
}

function parseTemplateInner(inner) {
  const parts = splitTopLevel(inner, '|');
  const first = (parts[0] || '').trim();
  const rawArgs = parts.slice(1);
  let name = first;
  let inlineArg = null;
  if (first.startsWith('#')) {
    const idx = first.indexOf(':');
    if (idx >= 0) {
      name = first.slice(0, idx).trim();
      inlineArg = first.slice(idx + 1).trim();
    }
  } else {
    const idx = first.indexOf(':');
    if (idx > 0 && /^[A-Za-z_][A-Za-z0-9_ ]*$/.test(first.slice(0, idx).trim()) &&
        /^(DISPLAYTITLE|DEFAULTSORT|DEFAULTSORTKEY|DISPLAYTITLE|PAGENAME|FULLPAGENAME|SITENAME|NAMESPACE|NAMESPACENUMBER|BASEPAGENAME|SUBJECTPAGENAME|TALKSPACE|CURRENTYEAR|CURRENTMONTH|CURRENTDAY2|CURRENTDAY|CURRENTTIME)$/i.test(first.slice(0, idx).trim())) {
      name = first.slice(0, idx).trim();
      inlineArg = first.slice(idx + 1);
    }
  }
  const positional = [];
  const named = {};
  for (const a of rawArgs) {
    const p = findTopLevelPipe(a); // always -1, kept for clarity
    const eq = findTopLevelEquals(a);
    if (eq > 0) {
      const k = a.slice(0, eq).trim();
      const v = a.slice(eq + 1).trim();
      if (/^\d+$/.test(k)) positional[Number(k) - 1] = v;
      else named[k.toLowerCase().replace(/\s+/g, ' ').trim()] = v;
    } else {
      positional.push(a.trim());
    }
  }
  return { name, inlineArg, positional, named };
}

function findTopLevelEquals(str) {
  let linkDepth = 0;
  let tmplDepth = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c === '[' && str[i + 1] === '[') { linkDepth++; i++; continue; }
    if (c === ']' && str[i + 1] === ']') { if (linkDepth > 0) linkDepth--; i++; continue; }
    if (c === '{' && str[i + 1] === '{') { tmplDepth++; i++; continue; }
    if (c === '}' && str[i + 1] === '}') { if (tmplDepth > 0) tmplDepth--; i++; continue; }
    if (c === '=' && linkDepth === 0 && tmplDepth === 0) return i;
  }
  return -1;
}

function parseAttrString(str) {
  const attrs = [];
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m;
  while ((m = re.exec(str))) {
    attrs.push([m[1].toLowerCase(), m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]]);
  }
  return attrs;
}

const TABLE_ATTRS = new Set(['class', 'style', 'id', 'width', 'align', 'cellpadding', 'cellspacing', 'border', 'role']);
const CELL_ATTRS = new Set(['class', 'style', 'id', 'title', 'align', 'valign', 'width', 'height', 'colspan', 'rowspan', 'scope', 'data-row-id', 'data-col-id']);
const INLINE_TAG_ATTRS = new Set(['style', 'class', 'title', 'id', 'align', 'lang', 'dir', 'colspan', 'rowspan']);

function sanitizeAttrs(attrs, allowed) {
  let out = '';
  for (const [k, v] of attrs) {
    if (!allowed.has(k) && !(k.startsWith('data-') && allowed.has('data-row-id'))) continue;
    let val = String(v);
    if (k === 'style') val = val.replace(/expression\s*\(/gi, '').replace(/javascript\s*:/gi, '');
    out += ' ' + k + '="' + escapeAttr(val) + '"';
  }
  return out;
}

function sanitizeTagAttrs(str, allowed) {
  return sanitizeAttrs(parseAttrString(str || ''), allowed);
}

function attrFromString(str, allowed) {
  const attrs = parseAttrString(str || '');
  return sanitizeAttrs(attrs, allowed);
}

function parseCssSize(v) {
  if (!v) return null;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/^(\d+)\s*px$/i);
  return m ? Number(m[1]) : null;
}

/* ---------------- preprocessing ---------------- */

const G = {
  fileByNorm: new Map(),
  pageByTitle: new Map(),
  pageByNorm: new Map(),
  categories: new Map(),
  navOrder: new Map(),
  imageStats: { resolved: 0, missing: 0, missingNames: new Set() },
};

function extractRefs(text, state) {
  const re = /<ref\b([^>]*?)\s*\/>|<ref\b([^>]*)>([\s\S]*?)<\/ref>/gi;
  return text.replace(re, (m, selfAttrs, pairAttrs, body) => {
    const attrs = selfAttrs !== undefined ? selfAttrs : pairAttrs;
    const nmMatch = attrs.match(/name\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/i);
    const name = nmMatch ? (nmMatch[1] !== undefined ? nmMatch[1] : nmMatch[2] !== undefined ? nmMatch[2] : nmMatch[3]) : null;
    const content = body !== undefined ? body.trim() : '';
    let num;
    if (name && state.refByName.has(name)) {
      num = state.refByName.get(name);
      if (content) {
        const existing = state.refs.find((r) => r.num === num);
        if (existing && existing.fallback) {
          existing.content = content;
          existing.fallback = false;
        }
      }
    } else if (!content && name) {
      num = state.refs.length + 1;
      state.refs.push({ num, content: '', fallback: true });
      state.refByName.set(name, num);
    } else if (!content && !name) {
      return '';
    } else {
      num = state.refs.length + 1;
      state.refs.push({ num, content, fallback: false });
      if (name) state.refByName.set(name, num);
    }
    const count = (state.refCiteCount.get(num) || 0) + 1;
    state.refCiteCount.set(num, count);
    const suffix = count > 1 ? '-' + count : '';
    const html = `<sup class="reference" id="cite_ref-${num}${suffix}"><a href="#cite_note-${num}">[${num}]</a></sup>`;
    return addToken(state, html, false);
  });
}

function buildRefsHtml(state) {
  if (!state.refs.length) return '';
  const items = state.refs.map((r) => {
    let inner;
    if (r.fallback || !r.content) {
      inner = '<span class="reference-missing">Reference details are not included in this archive.</span>';
    } else {
      const expanded = expandTemplates(r.content, state, 0);
      inner = renderInline(expanded, state);
    }
    return `<li id="cite_note-${r.num}"><span class="reference-text">${inner}</span> <a href="#cite_ref-${r.num}" class="cite-backlink" title="Jump up">↑</a></li>`;
  });
  return '<ol class="references">' + items.join('') + '</ol>';
}

function plainHeadingText(raw) {
  let s = String(raw || '');
  s = s.replace(/\{\{\s*(?:SITENAME|int:sitename)\s*\}\}/gi, 'Yura Hatsuki Wiki');
  s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (m, t, l) => (l !== undefined && l !== '' ? l : t.replace(/_/g, ' ')));
  s = s.replace(/\[https?:\/\/[^\s\]]+(?:\s+([^\]]*))?\]/gi, (m, l) => (l ? l : ''));
  s = s.replace(/\{\{[^{}]*\}\}/g, ' ');
  s = s.replace(/<[^>]*>/g, ' ');
  s = s.replace(/'''/g, '').replace(/''/g, '');
  s = decodeEntities(s);
  return s.replace(/\s+/g, ' ').trim();
}

function precomputeHeadings(raw) {
  const ids = [];
  const byText = new Map();
  const used = new Set();
  let ordinal = 0;
  const lines = String(raw || '').split(/\r?\n/);
  let inGallery = false;
  for (let line of lines) {
    if (/^\s*<gallery\b/i.test(line)) { inGallery = true; continue; }
    if (/^\s*<\/gallery>/i.test(line)) { inGallery = false; continue; }
    if (inGallery) continue;
    const m = line.match(/^(={1,6})\s*(.+?)\s*\1\s*$/);
    if (!m) continue;
    ordinal++;
    const text = plainHeadingText(m[2]);
    const id = makeUniqueId(slugifyHeading(text, ordinal), used);
    ids.push(id);
    const key = text.toLowerCase();
    if (!byText.has(key)) byText.set(key, id);
  }
  return { ids, byText };
}

function preprocess(raw, page, state) {
  let text = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');

  // Comments
  text = text.replace(/<!--[\s\S]*?-->/g, '');

  // <nowiki> (must happen before any other markup handling)
  text = text.replace(/<nowiki\b[^>]*>([\s\S]*?)<\/nowiki>/gi, (m, inner) =>
    addToken(state, escapeHtml(inner), false)
  );

  // <code> blocks: escaped text, but preserve tokenised <nowiki> contents
  text = text.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (m, inner) => {
    const body = escapeWithTokens(inner, state);
    return addToken(state, '<code>' + body + '</code>', false);
  });

  // Magic words
  text = text.replace(/__[A-Za-z][A-Za-z0-9_]*__/g, '');

  // References (before templates/links so their contents do not interfere)
  text = extractRefs(text, state);

  // Categories
  text = text.replace(/\[\[\s*Category\s*:([^\]|]+)(?:\|[^\]]*)?\]\]/gi, (m, rawCat) => {
    let cat = rawCat.trim();
    cat = cat.replace(/\{\{\s*SITENAME\s*\}\}/gi, SITE.title);
    cat = cat.replace(/\{\{[^{}]*\}\}/g, '').trim();
    if (cat && page.ns === 0 && !state.categoriesSet.has(cat)) {
      state.categoriesSet.add(cat);
      state.categories.push(cat);
    }
    return '';
  });

  // <references /> markers
  text = text.replace(
    /<references\b[^>]*?\/>|<references\b[^>]*>[\s\S]*?<\/references>|<references\b[^>]*>/gi,
    () => {
      state.refMarkerCount = (state.refMarkerCount || 0) + 1;
      return addToken(state, REFS_MARK, true);
    }
  );

  // Galleries
  text = text.replace(/<gallery\b([^>]*)>([\s\S]*?)<\/gallery>/gi, (m, attrs, inner) =>
    addToken(state, renderGallery(attrs, inner, state), true)
  );

  // Spotify embeds
  text = text.replace(/<spotify\b([^>]*?)\/?>/gi, (m, attrs) =>
    addToken(state, renderSpotify(attrs, state), true)
  );

  // Portable infobox tags (home page)
  text = text.replace(/<infobox\b([^>]*)>([\s\S]*?)<\/infobox>/gi, (m, attrs, inner) =>
    addToken(state, renderInfoboxTag(attrs, inner, state), true)
  );

  // Fandom layout / progress-tracking wrapper tags
  text = text.replace(/<\/?mainpage-[a-z0-9-]+\b[^>]*>/gi, '');
  text = text.replace(/<\/?table-progress-tracking\b[^>]*>/gi, '');

  // Templates and parser functions
  text = expandTemplates(text, state, 0);

  return text;
}

/* ---------------- template expansion ---------------- */

function expandTemplates(text, state, depth) {
  if (depth > 30 || !String(text).includes('{{')) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '{' && text[i + 1] === '{') {
      let j = i + 2;
      let d = 1;
      while (j < text.length && d > 0) {
        if (text[j] === '{' && text[j + 1] === '{') { d++; j += 2; }
        else if (text[j] === '}' && text[j + 1] === '}') { d--; j += 2; }
        else j++;
      }
      if (d > 0) { out += text.slice(i); break; }
      const inner = text.slice(i + 2, j - 2);
      out += renderTemplate(inner, state, depth + 1);
      i = j;
    } else {
      out += text[i];
      i++;
    }
  }
  return out;
}

function expandArg(raw, state, depth) {
  return expandTemplates(String(raw == null ? '' : raw), state, depth);
}

function inlineFromRaw(raw, state, depth) {
  return renderInline(expandArg(raw, state, depth), state);
}

function renderTemplate(inner, state, depth) {
  const { name: rawName, inlineArg, positional, named } = parseTemplateInner(inner);
  const name = rawName.trim();
  const lname = name.toLowerCase();

  // Parser functions and magic words
  if (name.startsWith('#')) {
    if (lname === '#if') {
      const test = expandArg(inlineArg || '', state, depth).trim();
      const chosen = test ? (positional[0] !== undefined ? positional[0] : '') : (positional[1] !== undefined ? positional[1] : '');
      return expandArg(chosen, state, depth);
    }
    if (lname === '#ifeq') {
      const a = expandArg(inlineArg || '', state, depth).trim();
      const b = expandArg(positional[0] !== undefined ? positional[0] : '', state, depth).trim();
      const chosen = a === b ? (positional[1] !== undefined ? positional[1] : '') : (positional[2] !== undefined ? positional[2] : '');
      return expandArg(chosen, state, depth);
    }
    if (lname === '#ifexist') {
      const target = expandArg(inlineArg || '', state, depth).trim().replace(/_/g, ' ');
      const page = G.pageByNorm.get(normTitle(target));
      const chosen = page ? (positional[0] !== undefined ? positional[0] : '') : (positional[1] !== undefined ? positional[1] : '');
      return expandArg(chosen, state, depth);
    }
    if (lname === '#switch') {
      const key = expandArg(inlineArg || '', state, depth).trim();
      let fallback = '';
      for (let i = 0; i < positional.length; i++) {
        const part = positional[i];
        if (part === undefined) continue;
        const eq = findTopLevelEquals(part);
        if (eq < 0) continue;
        const k = expandArg(part.slice(0, eq), state, depth).trim();
        const v = part.slice(eq + 1);
        if (k.toLowerCase() === '#default') { fallback = v; continue; }
        if (k === key) return expandArg(v, state, depth);
      }
      return expandArg(fallback, state, depth);
    }
    if (lname === '#ev') return addToken(state, renderEvTemplate(inlineArg, positional, state, depth), true);
    return addToken(state, '', false);
  }

  if (lname === 'sitename') return SITE.title;
  if (lname === 'pagename') return addToken(state, escapeHtml(state.title), false);
  if (lname === 'fullpagename') return addToken(state, escapeHtml(state.title), false);
  if (lname === 'basepagename') return addToken(state, escapeHtml(state.title.split('/')[0]), false);
  if (lname === 'namespace') return addToken(state, state.ns === 0 ? '' : '', false);
  if (lname === 'namespacenumber') return String(state.ns);
  if (lname === 'currentyear') return '2026';
  if (lname === 'currentmonth') return '12';
  if (lname === 'currentday2') return '31';
  if (lname === 'currentday') return '31';
  if (lname === 'displaytitle' || lname === 'defaultsort' || lname === 'defaultsortkey') return '';
  if (lname === 'namespace') return '';

  if (lname === 'album') {
    const html = renderAlbumInfobox(named, state, depth);
    return addToken(state, html, true);
  }
  if (lname === 'tracks') {
    const html = renderTracksTable(named, state, depth);
    return addToken(state, html, true);
  }
  if (lname === 'infobox song' || lname === 'infobox_song') {
    const html = renderSongInfobox(named, state, depth);
    return addToken(state, html, true);
  }
  if (lname === 'guest release' || lname === 'guest_release') {
    const html = renderGuestInfobox(named, state, depth);
    return addToken(state, html, true);
  }
  if (lname === 'heading') {
    const text = positional[0] !== undefined ? positional[0] : (inlineArg || '');
    const html = `<h2 class="wiki-heading">${inlineFromRaw(text, state, depth)}</h2>`;
    return addToken(state, html, true);
  }
  if (lname === 'quote' || lname === 'cquote') {
    const text = positional[0] !== undefined ? positional[0] : (named['1'] || named.text || '');
    return addToken(state, `<blockquote class="quote">${inlineFromRaw(text, state, depth)}</blockquote>`, true);
  }
  if (lname === 'hatnote' || lname === 'about' || lname === 'for' || lname === 'otheruses') {
    const parts = [];
    if (inlineArg) parts.push(inlineArg);
    for (const p of positional) if (p !== undefined) parts.push(p);
    const text = parts.filter((x) => String(x).trim()).join(' ');
    return addToken(state, `<div class="hatnote">${inlineFromRaw(text, state, depth)}</div>`, true);
  }
  if (lname === 'navbox') {
    const header = named.header ? inlineFromRaw(named.header, state, depth) : '';
    const body = named.body ? inlineFromRaw(named.body, state, depth) : '';
    const list = named.list ? inlineFromRaw(named.list, state, depth) : '';
    return addToken(state, `<div class="navbox">${header ? `<div class="navbox-header">${header}</div>` : ''}${body ? `<div class="navbox-body">${body}</div>` : ''}${list}</div>`, true);
  }

  // Unknown template: strip gracefully.
  return addToken(state, '', false);
}

/* ---------------- embeds, galleries, raw infobox ---------------- */

function renderSpotify(attrsStr, state) {
  const map = {};
  for (const [k, v] of parseAttrString(attrsStr)) map[k] = v;
  const uri = map.uri || '';
  const m = uri.match(/^spotify:([a-z]+):([A-Za-z0-9]+)/i);
  let src;
  if (m) {
    const type = m[1].toLowerCase();
    const id = m[2];
    src = `https://open.spotify.com/embed/${type}/${id}?utm_source=generator`;
  } else {
    const u = uri.match(/open\.spotify\.com\/(?:embed\/)?([a-z]+)\/([A-Za-z0-9]+)/i);
    if (u) src = `https://open.spotify.com/embed/${u[1].toLowerCase()}/${u[2]}?utm_source=generator`;
  }
  if (!src) return '';
  let height = map.height || '380';
  if (/^\d+$/.test(height)) height = height + 'px';
  const width = map.width || '100%';
  return `<div class="embed embed-spotify"><iframe src="${escapeAttr(src)}" width="${escapeAttr(width)}" height="${escapeAttr(height)}" style="border:0;border-radius:12px" loading="lazy" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" allowfullscreen title="Spotify player"></iframe></div>`;
}

function renderEvTemplate(serviceRaw, positional, state, depth) {
  const service = String(serviceRaw || '').trim().toLowerCase();
  const args = positional.map((p) => (p === undefined ? '' : expandArg(p, state, depth).trim()));
  if (service === 'youtube' || service === 'youtube.com' || service === 'yt') {
    let id = args[0] || '';
    const vm = id.match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{6,})/);
    if (vm) id = vm[1];
    if (!id) return '';
    const title = args[3] || args[4] || 'YouTube video';
    const src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(id);
    return `<div class="embed embed-youtube"><iframe src="${escapeAttr(src)}" title="${escapeAttr(title)}" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe></div>`;
  }
  if (service === 'soundcloud') {
    const url = args[0] || '';
    if (!url) return '';
    const safeUrl = /^https?:\/\//i.test(url) ? url : 'https://' + url;
    return `<div class="embed embed-soundcloud"><a href="${escapeAttr(safeUrl)}" target="_blank" rel="noopener noreferrer" class="embed-link">Listen on SoundCloud: ${escapeHtml(safeUrl)}</a></div>`;
  }
  // Other providers: render a simple external link.
  let url = args[0] || '';
  if (!url) return '';
  const safeUrl = /^https?:\/\//i.test(url) ? url : 'https://' + url;
  const label = args[3] || args[1] || service || 'External media';
  return `<div class="embed embed-link"><a href="${escapeAttr(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a></div>`;
}

function parseGalleryAttrs(attrsStr) {
  const out = {};
  for (const [k, v] of parseAttrString(attrsStr)) out[k] = v;
  return out;
}

function renderGallery(attrsStr, inner, state) {
  const attrs = parseGalleryAttrs(attrsStr);
  const mode = attrs.mode || 'traditional';
  const widths = parseCssSize(attrs.widths);
  const heights = parseCssSize(attrs.heights);
  const captionalign = attrs.captionalign || '';
  const packed = mode === 'packed' || mode === 'slideshow' || mode === 'scroll';
  const lines = String(inner || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const figures = [];
  for (const line of lines) {
    if (!/^(?:File|Image)\s*:/i.test(line)) continue;
    const parts = splitTopLevel(line, '|');
    const fileRaw = parts[0].trim();
    let caption = '';
    let linkTarget = null;
    const options = [];
    for (const p of parts.slice(1)) {
      const t = p.trim();
      const lm = t.match(/^link\s*=\s*(.*)$/i);
      if (lm) { linkTarget = lm[1].trim(); continue; }
      if (/^(?:alt|class|page|lang|start|end|width|height|upright)\s*=/i.test(t)) continue;
      options.push(p);
    }
    caption = options.join('|').trim();
    const captionHtml = caption ? renderInline(caption, state) : '';
    const fig = renderFileFigure(fileRaw, {
      captionHtml,
      linkTarget,
      gallery: true,
      packed,
      width: widths,
      height: heights,
      altExtra: caption,
      state,
    });
    figures.push(fig);
  }
  const classes = ['gallery'];
  if (attrs.mode) classes.push('gallery-' + attrs.mode.replace(/[^a-z0-9_-]/gi, ''));
  if (attrs.navigation === 'true') classes.push('gallery-navigation');
  if (captionalign) classes.push('gallery-captionalign-' + captionalign.replace(/[^a-z]/gi, ''));
  let style = '';
  if (widths) style += `--gallery-width:${widths}px;`;
  if (heights) style += `--gallery-height:${heights}px;`;
  let dataAttrs = '';
  if (attrs.mode) dataAttrs += ` data-mode="${escapeAttr(attrs.mode)}"`;
  if (attrs.widths) dataAttrs += ` data-widths="${escapeAttr(attrs.widths)}"`;
  if (attrs.heights) dataAttrs += ` data-heights="${escapeAttr(attrs.heights)}"`;
  if (attrs.navigation) dataAttrs += ` data-navigation="${escapeAttr(attrs.navigation)}"`;
  const styleAttr = style ? ` style="${escapeAttr(style)}"` : '';
  return `<div class="${classes.join(' ')}"${dataAttrs}${styleAttr}>${figures.join('')}</div>`;
}

function renderInfoboxTag(attrsStr, inner, state) {
  const attrs = parseAttrString(attrsStr);
  let type = 'infobox';
  for (const [k, v] of attrs) if (k === 'type') type = v;
  const typeClass = type.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const titleMatch = inner.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  let titleHtml = '';
  if (titleMatch) {
    const d = titleMatch[1].match(/<default\b[^>]*>([\s\S]*?)<\/default>/i);
    titleHtml = renderInline(d ? d[1] : titleMatch[1].replace(/<[^>]*>/g, ''), state);
  }
  const rows = [];
  const dataRe = /<data\b([^>]*)>([\s\S]*?)<\/data>/gi;
  let dm;
  while ((dm = dataRe.exec(inner))) {
    const dattrs = dm[1];
    const dbody = dm[2];
    const srcM = dattrs.match(/source\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const source = srcM ? (srcM[1] || srcM[2] || srcM[3]) : '';
    const labelM = dbody.match(/<label\b[^>]*>([\s\S]*?)<\/label>/i);
    const defaultM = dbody.match(/<default\b[^>]*>([\s\S]*?)<\/default>/i);
    let valRaw = defaultM ? defaultM[1] : dbody.replace(/<label\b[^>]*>[\s\S]*?<\/label>/gi, '').replace(/<[^>]*>/g, '');
    valRaw = valRaw.trim();
    if (!valRaw) continue;
    const label = labelM ? labelM[1].replace(/<[^>]*>/g, '').trim() : source.replace(/_/g, ' ');
    rows.push(`<dt>${escapeHtml(label)}</dt><dd>${renderInline(valRaw, state)}</dd>`);
  }
  let html = `<aside class="infobox infobox-${typeClass}">`;
  if (titleHtml) html += `<h2 class="infobox-title">${titleHtml}</h2>`;
  if (rows.length) html += `<dl class="infobox-data">${rows.join('')}</dl>`;
  html += '</aside>';
  return html;
}
/* ---------------- images & links ---------------- */

function lookupFile(name) {
  return G.fileByNorm.get(normFileTitle(name)) || null;
}

function finalPageOf(page) {
  if (!page) return null;
  let cur = page;
  const seen = new Set();
  while (cur && cur.isRedirect) {
    if (seen.has(cur.title)) return null;
    seen.add(cur.title);
    const nextTitle = cur.redirectTarget;
    if (!nextTitle) return null;
    const next = G.pageByNorm.get(normTitle(nextTitle));
    if (!next) return null;
    cur = next;
  }
  return cur;
}

function anchorFor(pageTitle, section) {
  if (!section) return '';
  const info = G.headingMap.get(pageTitle);
  if (info) {
    const key = String(section).replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    const id = info.byText.get(key);
    if (id) return id;
  }
  return slugifyHeading(section, 1);
}

function findClosingBrackets(text, start) {
  let depth = 1;
  let j = start;
  while (j < text.length) {
    if (text[j] === '[' && text[j + 1] === '[') { depth++; j += 2; }
    else if (text[j] === ']' && text[j + 1] === ']') { depth--; if (depth === 0) return j; j += 2; }
    else j++;
  }
  return -1;
}

function resolveInternalTarget(targetRaw, state) {
  let raw = String(targetRaw || '').trim();
  let display = raw.replace(/^:/, '').replace(/_/g, ' ');
  if (!raw) return { found: false, display: '' };
  if (raw.startsWith(':')) raw = raw.slice(1).trim();
  let base = raw;
  let section = '';
  const hash = raw.indexOf('#');
  if (hash >= 0) {
    base = raw.slice(0, hash).trim();
    section = raw.slice(hash + 1).trim();
  }
  const displayBase = base.replace(/_/g, ' ') || (section ? section : '');
  display = displayBase + (section ? '#' + section : '');
  if (!base && section) {
    return { found: true, href: '#' + anchorFor(state.title, section), display: section };
  }
  const catM = base.match(/^category\s*:\s*(.*)$/i);
  if (catM) {
    const catName = catM[1].replace(/_/g, ' ').trim();
    let cat = G.categories.get(catName);
    if (!cat) {
      for (const [k, v] of G.categories) {
        if (k.toLowerCase() === catName.toLowerCase()) { cat = v; break; }
      }
    }
    if (cat) return { found: true, href: cat.url, display };
    return { found: false, display };
  }
  const fileM = base.match(/^(?:file|image)\s*:\s*(.*)$/i);
  if (fileM) {
    const f = lookupFile(fileM[1]);
    if (f) return { found: true, href: f.url, display, externalFile: true };
    return { found: false, display };
  }
  const page = G.pageByNorm.get(normTitle(base));
  if (!page) return { found: false, display };
  const final = finalPageOf(page);
  if (!final) return { found: false, display };
  let href = final.url;
  if (section) href += '#' + anchorFor(final.title, section);
  return { found: true, href, display, page: final };
}

function wrapMediaLink(innerHtml, linkTarget, state) {
  if (!linkTarget) return innerHtml;
  const t = String(linkTarget).trim();
  if (!t) return innerHtml;
  let href = null;
  let external = false;
  if (/^https?:\/\//i.test(t)) { href = t; external = true; }
  else if (/^\/\//.test(t)) { href = 'https:' + t; external = true; }
  else {
    const info = resolveInternalTarget(t, state);
    if (info.found) href = info.href;
  }
  if (!href) return innerHtml;
  const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : '';
  return `<a href="${escapeAttr(href)}"${attrs}>${innerHtml}</a>`;
}

function renderFileFigure(fileRaw, opts) {
  const state = opts.state;
  const cleanName = String(fileRaw || '').replace(/^\s*(?:File|Image)\s*:\s*/i, '').trim();
  const displayName = cleanName.replace(/_/g, ' ');
  const file = lookupFile(cleanName);
  const captionHtml = opts.captionHtml || '';
  let alt = opts.alt;
  if (alt === undefined || alt === null || alt === '') {
    alt = captionHtml ? stripHtml(captionHtml) : displayName;
  }
  const classes = ['wiki-image'];
  if (opts.gallery) classes.push('gallery-item');
  else if (opts.thumb) classes.push('wiki-image-thumb');
  if (opts.frameless) classes.push('wiki-image-frameless');
  if (opts.align) classes.push('wiki-image-align-' + opts.align);
  if (opts.packed) classes.push('gallery-packed-item');

  if (!file) {
    G.imageStats.missing++;
    G.imageStats.missingNames.add(displayName);
    classes.push('wiki-image-missing');
    const cap = captionHtml || escapeHtml(displayName);
    return `<figure class="${classes.join(' ')}"><div class="missing-image">Image not available: ${escapeHtml(displayName)}</div>${cap ? `<figcaption>${cap}</figcaption>` : ''}</figure>`;
  }
  G.imageStats.resolved++;

  let displayW = opts.width || opts.sizeW || null;
  let displayH = opts.height || opts.sizeH || null;
  const styles = [];
  if (opts.gallery && displayW && displayH) {
    styles.push(`width:${displayW}px`, `height:${displayH}px`, 'object-fit:cover', 'max-width:100%');
  } else if (displayW && displayH) {
    styles.push(`width:${displayW}px`, `height:${displayH}px`, 'max-width:100%');
  } else if (displayW) {
    styles.push(`width:${displayW}px`, 'max-width:100%', 'height:auto');
  } else if (displayH) {
    styles.push(`height:${displayH}px`, 'max-width:100%', 'width:auto');
  }
  const styleAttr = styles.length ? ` style="${escapeAttr(styles.join(';'))}"` : '';
  const naturalAttrs = (file.width ? ` width="${file.width}"` : '') + (file.height ? ` height="${file.height}"` : '');
  const isVideo = /^video\//i.test(file.mime || '') || /\.(?:mp4|webm|ogv)$/i.test(file.url || '');
  let media;
  if (isVideo) {
    media = `<video${styleAttr}${naturalAttrs} controls preload="metadata"><source src="${escapeAttr(file.url)}" type="${escapeAttr(file.mime || 'video/mp4')}">Your browser does not support the video tag.</video>`;
  } else {
    media = `<img src="${escapeAttr(file.url)}" alt="${escapeAttr(alt)}" loading="lazy" decoding="async"${naturalAttrs}${styleAttr}>`;
  }
  if (opts.linkTarget) media = wrapMediaLink(media, opts.linkTarget, state);
  const figcaption = captionHtml ? `<figcaption>${captionHtml}</figcaption>` : '';
  return `<figure class="${classes.join(' ')}">${media}${figcaption}</figure>`;
}

function renderFileFromLinkSyntax(inner, state) {
  const parts = splitTopLevel(inner, '|');
  const fileRaw = parts[0].trim();
  const rest = parts.slice(1);
  const opts = { state };
  const captionParts = [];
  for (const p of rest) {
    const t = p.trim();
    if (!t) continue;
    if (/^(?:thumb|thumbnail)$/i.test(t)) { opts.thumb = true; continue; }
    if (/^(?:frame|framed)$/i.test(t)) { opts.frame = true; continue; }
    if (/^frameless$/i.test(t)) { opts.frameless = true; continue; }
    if (/^(?:border|upright)$/i.test(t)) continue;
    if (/^(left|right|center|none)$/i.test(t)) { opts.align = t.toLowerCase(); continue; }
    const sz = t.match(/^(\d+)(?:x(\d+))?px$/i);
    if (sz) { opts.sizeW = Number(sz[1]); if (sz[2]) opts.sizeH = Number(sz[2]); continue; }
    const altM = t.match(/^alt\s*=\s*(.*)$/i);
    if (altM) { opts.alt = altM[1]; continue; }
    const linkM = t.match(/^link\s*=\s*(.*)$/i);
    if (linkM) { opts.linkTarget = linkM[1].trim(); continue; }
    if (/^class\s*=/i.test(t)) { continue; }
    if (/^upright\s*=/i.test(t)) { continue; }
    if (/^(?:page|lang|start|end)\s*=/i.test(t)) { continue; }
    captionParts.push(p);
  }
  const captionRaw = captionParts.join('|').trim();
  if (captionRaw) {
    opts.captionHtml = renderInline(captionRaw, state);
    if (!opts.alt) opts.alt = plainHeadingText(captionRaw);
  }
  return renderFileFigure(fileRaw, opts);
}

function renderInternalLink(inner, state) {
  if (/^\s*(?:File|Image)\s*:/i.test(inner)) {
    return renderFileFromLinkSyntax(inner, state);
  }
  const parts = splitTopLevel(inner, '|');
  const targetRaw = parts[0].trim();
  let labelRaw = parts.length > 1 ? parts.slice(1).join('|') : '';
  const info = resolveInternalTarget(targetRaw, state);
  let labelHtml;
  if (!labelRaw || !labelRaw.trim()) {
    labelHtml = escapeHtml(info.display || targetRaw.replace(/_/g, ' '));
  } else {
    labelHtml = renderInline(labelRaw, state);
  }
  if (info.found) {
    return `<a class="wikilink" href="${escapeAttr(info.href)}">${labelHtml}</a>`;
  }
  return `<span class="redlink" title="Not in this archive">${labelHtml}</span>`;
}

function renderExternalLink(url, labelRaw, state) {
  let href = url;
  if (/^\/\//.test(href)) href = 'https:' + href;
  let labelHtml;
  if (labelRaw && labelRaw.trim()) {
    labelHtml = renderInline(labelRaw.trim(), state);
  } else {
    labelHtml = escapeHtml(url);
  }
  return `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`;
}

const INLINE_ALLOWED_TAGS = new Set([
  'br', 'small', 'u', 'b', 'i', 'em', 'strong', 'sub', 'sup', 'cite', 'tt', 'var', 's',
  'del', 'ins', 'span', 'div', 'p', 'center', 'blockquote', 'code', 'big', 'font', 'wbr',
]);

function renderInline(text, state) {
  const s = String(text == null ? '' : text);
  let out = '';
  let i = 0;
  const fmt = [];
  function toggleFmt(kind) {
    const tag = kind === 'strong' ? 'strong' : 'em';
    const close = `</${tag}>`;
    const open = `<${tag}>`;
    const idx = fmt.lastIndexOf(tag);
    if (idx >= 0) {
      fmt.splice(idx, 1);
      out += close;
    } else {
      fmt.push(tag);
      out += open;
    }
  }
  while (i < s.length) {
    const c = s[i];

    // Restore-protected token marker (leave for final token resolution)
    if (c === '\u0001') {
      const sub = s.slice(i);
      const tm = sub.match(/^\u0001T\d+\u0002/);
      if (tm) { out += tm[0]; i += tm[0].length; continue; }
      if (sub.startsWith(REFS_MARK)) { out += REFS_MARK; i += REFS_MARK.length; continue; }
      out += ' ';
      i++;
      continue;
    }

    // Internal link / image
    if (c === '[' && s[i + 1] === '[') {
      const end = findClosingBrackets(s, i + 2);
      if (end >= 0) {
        const inner = s.slice(i + 2, end);
        out += renderInternalLink(inner, state);
        i = end + 2;
        continue;
      }
    }

    // External link
    if (c === '[') {
      const sub = s.slice(i);
      const em = sub.match(/^\[([a-z][a-z0-9+.-]*:\/\/[^\s\]]+|\/\/[^\s\]]+)(?:\s+([^\]]*))?\]/i);
      if (em) {
        out += renderExternalLink(em[1], em[2] || '', state);
        i += em[0].length;
        continue;
      }
    }

    // HTML tag
    if (c === '<') {
      const sub = s.slice(i);
      const tm = sub.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>/);
      if (tm) {
        const closing = tm[1] === '/';
        const tag = tm[2].toLowerCase();
        if (INLINE_ALLOWED_TAGS.has(tag)) {
          if (tag === 'br') {
            out += '<br>';
          } else if (closing) {
            out += `</${tag}>`;
          } else {
            let attrStr = '';
            if (tag === 'span' || tag === 'div' || tag === 'p' || tag === 'center' || tag === 'blockquote' || tag === 'font') {
              attrStr = sanitizeTagAttrs(tm[3], INLINE_TAG_ATTRS);
            }
            out += `<${tag}${attrStr}>`;
          }
          i += tm[0].length;
          continue;
        }
      }
      out += '&lt;';
      i++;
      continue;
    }

    // HTML entity
    if (c === '&') {
      const sub = s.slice(i);
      const ent = sub.match(/^&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);/i);
      if (ent) { out += ent[0]; i += ent[0].length; continue; }
      out += '&amp;';
      i++;
      continue;
    }

    // Wiki bold / italic apostrophes
    if (c === "'" && s[i + 1] === "'") {
      let count = 0;
      while (s[i + count] === "'") count++;
      i += count;
      if (count >= 5) { toggleFmt('strong'); toggleFmt('em'); }
      else if (count >= 3) { toggleFmt('strong'); }
      else { toggleFmt('em'); }
      continue;
    }

    // Bare URL
    if ((c === 'h' || c === 'H') && /^https?:\/\//i.test(s.slice(i))) {
      const prev = i > 0 ? s[i - 1] : '';
      if (!/[A-Za-z0-9_\/.:-]/.test(prev)) {
        let j = i;
        while (j < s.length && !/[\s<>"\]}]/.test(s[j])) j++;
        let url = s.slice(i, j);
        while (/[.,;:!?]$/.test(url)) url = url.slice(0, -1);
        if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
        if (url.length > 8) {
          out += `<a href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`;
          i += url.length;
          continue;
        }
      }
    }

    // Leftover template syntax shouldn't leak; skip it
    if (c === '{' && s[i + 1] === '{') {
      let j = i + 2;
      let d = 1;
      while (j < s.length && d > 0) {
        if (s[j] === '{' && s[j + 1] === '{') { d++; j += 2; }
        else if (s[j] === '}' && s[j + 1] === '}') { d--; j += 2; }
        else j++;
      }
      i = j;
      continue;
    }
    if (c === '}' && s[i + 1] === '}') { i += 2; continue; }

    if (c === '\n') { out += ' '; i++; continue; }
    out += escapeHtml(c);
    i++;
  }
  while (fmt.length) out += fmt.pop() === 'strong' ? '</strong>' : '</em>';
  return out;
}
/* ---------------- template renderers ---------------- */

function makeWikiLinkFromTarget(target, labelHtml, state) {
  const info = resolveInternalTarget(target, state);
  if (info.found) return `<a class="wikilink" href="${escapeAttr(info.href)}">${labelHtml}</a>`;
  return `<span class="redlink" title="Not in this archive">${labelHtml}</span>`;
}

function renderInfoboxImage(raw, state, depth) {
  const v = expandArg(String(raw == null ? '' : raw), state, depth).trim();
  if (!v) return '';
  if (v.startsWith('[[')) return renderInline(v, state);
  return renderFileFigure('File:' + v.replace(/^(?:File|Image)\s*:\s*/i, '').replace(/^\[\[|\]\]$/g, ''), { state });
}

const PARAM_LABELS = {
  artist: 'Artist',
  released: 'Released',
  genre: 'Genre',
  catalogue: 'Catalogue',
  catalog: 'Catalogue',
  event: 'Event',
  label: 'Label',
  record_label: 'Record label',
  producer: 'Producer',
  recorded: 'Recorded',
  length: 'Length',
  format: 'Format',
  price: 'Price',
  type: 'Type',
  album: 'Album',
  circle: 'Circle',
  name: 'Name',
};

function formatParamLabel(key) {
  if (PARAM_LABELS[key]) return PARAM_LABELS[key];
  return key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function buildInfoboxRows(named, order, skip, state, depth) {
  const rows = [];
  const used = new Set();
  const add = (key) => {
    if (skip.has(key) || used.has(key)) return;
    used.add(key);
    const val = named[key];
    if (val === undefined || !String(val).trim()) return;
    rows.push(`<dt>${escapeHtml(formatParamLabel(key))}</dt><dd>${inlineFromRaw(val, state, depth)}</dd>`);
  };
  for (const k of order) add(k);
  for (const k of Object.keys(named)) add(k);
  return rows.length ? `<dl class="infobox-data">${rows.join('')}</dl>` : '';
}

function renderAlbumInfobox(named, state, depth) {
  const titleRaw = named.title !== undefined && String(named.title).trim() ? named.title : state.title;
  let html = '<aside class="infobox infobox-album">';
  html += `<h2 class="infobox-title">${inlineFromRaw(titleRaw, state, depth)}</h2>`;
  if (named.image) html += renderInfoboxImage(named.image, state, depth);
  html += buildInfoboxRows(
    named,
    ['artist', 'released', 'genre', 'catalogue', 'event', 'label', 'recorded', 'length', 'producer', 'format', 'price'],
    new Set(['title', 'image', 'imagecaption']),
    state,
    depth
  );
  html += '</aside>';
  return html;
}

function renderGuestInfobox(named, state, depth) {
  const titleRaw = named.title !== undefined && String(named.title).trim() ? named.title : state.title;
  let html = '<aside class="infobox infobox-guest-release">';
  html += `<h2 class="infobox-title">${inlineFromRaw(titleRaw, state, depth)}</h2>`;
  if (named.image) html += renderInfoboxImage(named.image, state, depth);
  html += buildInfoboxRows(
    named,
    ['circle', 'artist', 'released', 'catalogue', 'event', 'label', 'genre'],
    new Set(['title', 'image', 'imagecaption']),
    state,
    depth
  );
  html += '</aside>';
  return html;
}

function renderSongInfobox(named, state, depth) {
  const titleRaw = named.name || named.title || state.title;
  let html = '<aside class="infobox infobox-song">';
  html += `<h2 class="infobox-title">${inlineFromRaw(titleRaw, state, depth)}</h2>`;
  if (named.image) {
    let fig = renderInfoboxImage(named.image, state, depth);
    if (named.imagecaption && fig.includes('</figure>')) {
      fig = fig.replace(/<\/figure>\s*$/, `<figcaption>${inlineFromRaw(named.imagecaption, state, depth)}</figcaption></figure>`);
    }
    html += fig;
  }
  html += buildInfoboxRows(
    named,
    ['artist', 'released', 'type', 'album', 'circle', 'label', 'genre', 'length'],
    new Set(['name', 'title', 'image', 'imagecaption']),
    state,
    depth
  );
  html += '</aside>';
  return html;
}

function renderTracksTable(named, state, depth) {
  let rows = '';
  let count = 0;
  for (let n = 1; n <= 200; n++) {
    const title = named['track ' + n];
    const link = named['track ' + n + ' link'];
    const writer = named['writer ' + n] !== undefined ? named['writer ' + n] : named['credits ' + n];
    const mix = named['mix ' + n];
    const len = named['length ' + n];
    if ((title === undefined || !String(title).trim()) && (link === undefined || !String(link).trim())) break;
    const titleRaw = title !== undefined ? String(title) : '';
    let titleHtml;
    if (link && String(link).trim()) {
      const target = expandArg(String(link), state, depth).trim();
      if (target.startsWith('[[') || /^https?:\/\//i.test(target)) {
        titleHtml = target.startsWith('[[')
          ? renderInline(target, state)
          : renderExternalLink(target, titleRaw, state);
      } else {
        titleHtml = makeWikiLinkFromTarget(target, renderInline(expandArg(titleRaw, state, depth), state), state);
      }
    } else {
      titleHtml = renderInline(expandArg(titleRaw, state, depth), state);
    }
    let credits = '';
    if (writer !== undefined && String(writer).trim()) credits += inlineFromRaw(String(writer), state, depth);
    if (mix !== undefined && String(mix).trim()) {
      credits += (credits ? '<br>' : '') + '<span class="track-mix">Mix: ' + inlineFromRaw(String(mix), state, depth) + '</span>';
    }
    const lenHtml = len !== undefined ? inlineFromRaw(String(len), state, depth) : '';
    rows += `<tr><td class="tracklist-number">${n}</td><td class="tracklist-title">${titleHtml}</td><td class="tracklist-credits">${credits}</td><td class="tracklist-length">${lenHtml}</td></tr>`;
    count++;
  }
  if (!count) return '';
  const total = named['total length'] !== undefined ? named['total length'] : named['total_length'];
  let tfoot = '';
  if (total !== undefined && String(total).trim()) {
    tfoot = `<tfoot><tr class="tracklist-total"><td colspan="3">Total length</td><td>${inlineFromRaw(String(total), state, depth)}</td></tr></tfoot>`;
  }
  return `<table class="wikitable tracklist"><thead><tr><th class="tracklist-number">No.</th><th class="tracklist-title">Title</th><th class="tracklist-credits">Credits</th><th class="tracklist-length">Length</th></tr></thead><tbody>${rows}</tbody>${tfoot}</table>`;
}

/* ---------------- block parser ---------------- */

function splitTopLevelSeq(str, sep) {
  const parts = [];
  let cur = '';
  let linkDepth = 0;
  let tmplDepth = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c === '[' && str[i + 1] === '[') { linkDepth++; cur += '[['; i++; continue; }
    if (c === ']' && str[i + 1] === ']') { if (linkDepth > 0) linkDepth--; cur += ']]'; i++; continue; }
    if (c === '{' && str[i + 1] === '{') { tmplDepth++; cur += '{{'; i++; continue; }
    if (c === '}' && str[i + 1] === '}') { if (tmplDepth > 0) tmplDepth--; cur += '}}'; i++; continue; }
    if (linkDepth === 0 && tmplDepth === 0 && str.startsWith(sep, i)) {
      parts.push(cur);
      cur = '';
      i += sep.length - 1;
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

function parseTableCell(raw, isTh) {
  let s = String(raw || '').trim();
  let attrs = '';
  const p = findTopLevelPipe(s);
  if (p > 0) {
    const before = s.slice(0, p).trim();
    const looksLikeAttrs = before.includes('=') &&
      /^(?:[a-zA-Z_:][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s]+)\s*)+$/.test(before) &&
      !before.includes('[[') && !before.includes('{{');
    if (looksLikeAttrs) {
      attrs = sanitizeTagAttrs(before, CELL_ATTRS);
      s = s.slice(p + 1).trim();
    }
  }
  return { th: !!isTh, attrs, content: s };
}

function renderTableBlock(lines, start, state) {
  const openLine = lines[start].trim();
  const openAttrsRaw = openLine.replace(/^\{\|/, '').trim();
  const pairs = parseAttrString(openAttrsRaw);
  const attrs = [];
  let hasClass = false;
  for (const [k, v] of pairs) {
    if (!TABLE_ATTRS.has(k) && !(k.startsWith('data-') && false)) continue;
    if (k === 'class') {
      hasClass = true;
      attrs.push([k, /\bwikitable\b/.test(v) ? v : ('wikitable ' + v).trim()]);
    } else {
      attrs.push([k, v]);
    }
  }
  if (!hasClass) attrs.unshift(['class', 'wikitable']);
  let tableAttrs = '';
  for (const [k, v] of attrs) tableAttrs += ` ${k}="${escapeAttr(v)}"`;

  let caption = '';
  const rows = [];
  let currentRow = null;
  function flushRow() {
    if (currentRow && currentRow.cells.length) rows.push(currentRow);
    currentRow = null;
  }
  let i = start + 1;
  for (; i < lines.length; i++) {
    const trim = lines[i].trim();
    if (trim.startsWith('|}')) { flushRow(); i++; break; }
    if (!trim) continue;
    if (trim.startsWith('|+')) {
      caption = trim.slice(2).replace(/^\s*\|/, '').trim();
      continue;
    }
    if (trim.startsWith('|-')) {
      flushRow();
      continue;
    }
    if (trim.startsWith('!')) {
      if (!currentRow) currentRow = { cells: [] };
      const cells = splitTopLevelSeq(trim.slice(1), '!!');
      for (const cell of cells) currentRow.cells.push(parseTableCell(cell, true));
      continue;
    }
    if (trim.startsWith('|')) {
      if (!currentRow) currentRow = { cells: [] };
      const cells = splitTopLevelSeq(trim.slice(1), '||');
      for (const cell of cells) currentRow.cells.push(parseTableCell(cell, false));
      continue;
    }
    // Continuation of previous cell
    if (currentRow && currentRow.cells.length) {
      currentRow.cells[currentRow.cells.length - 1].content += ' ' + trim;
    }
  }
  flushRow();
  let html = `<table${tableAttrs}>`;
  if (caption) html += `<caption>${renderInline(caption, state)}</caption>`;
  for (const row of rows) {
    html += '<tr>';
    for (const cell of row.cells) {
      const tag = cell.th ? 'th' : 'td';
      html += `<${tag}${cell.attrs}>${renderInline(cell.content, state)}</${tag}>`;
    }
    html += '</tr>';
  }
  html += '</table>';
  return { html, next: i };
}

function renderListBlock(lines, start, state) {
  const items = [];
  let i = start;
  while (i < lines.length && /^[*#]/.test(lines[i].trim())) {
    const m = lines[i].trim().match(/^([*#]+)\s*(.*)$/);
    if (!m) break;
    items.push({ prefix: m[1], text: m[2] });
    i++;
  }
  let out = '';
  const stack = [];
  for (const item of items) {
    const depth = item.prefix.length;
    while (stack.length > depth) {
      const f = stack.pop();
      if (f.hasLi) out += '</li>';
      out += `</${f.tag}>`;
    }
    while (stack.length < depth) {
      const ch = item.prefix[stack.length] || '*';
      const tag = ch === '#' ? 'ol' : 'ul';
      out += `<${tag}>`;
      stack.push({ tag, hasLi: false });
    }
    const top = stack[stack.length - 1];
    if (top.hasLi) out += '</li>';
    out += '<li>' + renderInline(item.text, state);
    top.hasLi = true;
  }
  while (stack.length) {
    const f = stack.pop();
    if (f.hasLi) out += '</li>';
    out += `</${f.tag}>`;
  }
  return { html: out, next: i };
}

function renderDefListBlock(lines, start, state) {
  let out = '<dl>';
  let i = start;
  while (i < lines.length && /^[;:]/.test(lines[i].trim())) {
    const trim = lines[i].trim();
    const tag = trim[0] === ';' ? 'dt' : 'dd';
    out += `<${tag}>${renderInline(trim.slice(1).trim(), state)}</${tag}>`;
    i++;
  }
  out += '</dl>';
  return { html: out, next: i };
}

function renderDivBlockLine(trim, state) {
  const m = trim.match(/^<div\b([^>]*)>([\s\S]*)<\/div>\s*$/i);
  if (!m) return renderInline(trim, state);
  return `<div${sanitizeTagAttrs(m[1], INLINE_TAG_ATTRS)}>${renderInline(m[2], state)}</div>`;
}

function onlyTokensLine(trim, state) {
  if (!/^(?:\u0001T\d+\u0002\s*)+$/.test(trim)) return null;
  const out = [];
  const re = /\u0001T(\d+)\u0002/g;
  let m;
  while ((m = re.exec(trim))) {
    const tok = state.tokens[Number(m[1])];
    out.push({ idx: Number(m[1]), block: !!(tok && tok.block) });
  }
  return out;
}

function renderBlocks(text, state) {
  const lines = String(text || '').split('\n');
  let html = '';
  let para = [];
  const flush = () => {
    if (!para.length) return;
    const content = para.join('\n');
    para = [];
    if (!content.trim()) return;
    const rendered = renderInline(content, state);
    // Skip paragraphs that resolve to nothing (e.g. stripped templates/magic)
    const resolvedCheck = resolveTokens(rendered, state);
    if (!resolvedCheck.trim()) return;
    html += '<p>' + rendered + '</p>';
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trim = line.trim();
    if (!trim) { flush(); i++; continue; }

    if (trim.startsWith('{|')) {
      flush();
      const res = renderTableBlock(lines, i, state);
      html += res.html;
      i = res.next;
      continue;
    }
    if (/^[*#]/.test(trim)) {
      flush();
      const res = renderListBlock(lines, i, state);
      html += res.html;
      i = res.next;
      continue;
    }
    if (/^[;:]/.test(trim)) {
      flush();
      const res = renderDefListBlock(lines, i, state);
      html += res.html;
      i = res.next;
      continue;
    }
    const hm = line.match(/^(={1,6})\s*(.+?)\s*\1\s*$/);
    if (hm) {
      flush();
      const level = hm[1].length;
      const rawText = hm[2];
      const inner = renderInline(rawText, state);
      const resolvedInner = resolveTokens(inner, state);
      const plain = stripHtml(resolvedInner);
      let id;
      if (state.headingCounter < state.headingIds.length) {
        id = state.headingIds[state.headingCounter];
      } else {
        id = makeUniqueId(slugifyHeading(plain, state.headingCounter + 1), state.fallbackHeadingIds);
      }
      state.headingCounter++;
      if (level >= 2) state.toc.push({ level, id, text: plain });
      html += `<h${level} id="${escapeAttr(id)}">${inner}</h${level}>`;
      i++;
      continue;
    }
    if (/^-{4,}\s*$/.test(trim)) {
      flush();
      html += '<hr>';
      i++;
      continue;
    }
    const toks = onlyTokensLine(trim, state);
    if (toks && toks.length && toks.every((t) => t.block)) {
      flush();
      html += trim;
      i++;
      continue;
    }
    if (/^\[\[\s*(?:File|Image)\s*:/i.test(trim)) {
      const close = findClosingBrackets(trim, 2);
      if (close === trim.length - 2) {
        flush();
        html += renderInline(trim, state);
        i++;
        continue;
      }
    }
    if (/^<div\b/i.test(trim) && /<\/div>\s*$/i.test(trim)) {
      flush();
      html += renderDivBlockLine(trim, state);
      i++;
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return html;
}
/* ---------------- excerpts, validation, build ---------------- */

function makeExcerpt(html) {
  let s = String(html || '')
    .replace(/<sup class="reference"[\s\S]*?<\/sup>/gi, '')
    .replace(/<aside\b[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<figure\b[\s\S]*?<\/figure>/gi, ' ')
    .replace(/<table\b[\s\S]*?<\/table>/gi, ' ')
    .replace(/<div class="embed[\s\S]*?<\/div>/gi, ' ')
    .replace(/<div class="gallery[\s\S]*?<\/div>/gi, ' ')
    .replace(/<div class="navbox[\s\S]*?<\/div>/gi, ' ')
    .replace(/<section class="references[\s\S]*?<\/section>/gi, ' ')
    .replace(/<ol class="references">[\s\S]*?<\/ol>/gi, ' ')
    .replace(/<h[1-6]\b[\s\S]*?<\/h[1-6]>/gi, ' ');
  s = s.replace(/<\/?(?:p|div|li|tr|td|th|h[1-6]|figure|figcaption|table|blockquote|aside|section|ul|ol|dl|dt|dd)\b[^>]*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ');
  let text = decodeEntities(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
  if (!text) text = stripHtml(html);
  if (text.length > 200) {
    let cut = text.slice(0, 199);
    const sp = cut.lastIndexOf(' ');
    if (sp > 120) cut = cut.slice(0, sp);
    cut = cut.replace(/[\s,.;:!?\-–—]+$/g, '');
    text = cut + '…';
  }
  return text;
}

function validateOutput(result) {
  const patterns = [
    ['template braces', /\{\{|\}\}/],
    ['wikilink brackets', /\[\[|\]\]/],
    ['ref tag', /<ref\b|<\/ref>/i],
    ['table markup', /\|-|\|\}/],
    ['raw file link', /\[\[\s*(?:File|Image)\s*:/i],
    ['redirect leak', /(?:^|[\s>])#REDIRECT\b/i],
    ['spotify tag', /<spotify\b/i],
    ['mainpage tag', /<mainpage-/i],
    ['gallery tag', /<gallery\b/i],
    ['references tag', /<references\b/i],
    ['infobox tag', /<infobox\b/i],
    ['table start', /\{\|/],
  ];
  const failures = [];
  let total = 0;
  for (const page of result.pages) {
    let html = String(page.html || '')
      .replace(/<pre\b[\s\S]*?<\/pre>/gi, '')
      .replace(/<code\b[\s\S]*?<\/code>/gi, '');
    const found = [];
    for (const [name, re] of patterns) {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
      let m;
      while ((m = g.exec(html))) {
        const start = Math.max(0, m.index - 40);
        const snippet = html.slice(start, m.index + m[0].length + 60).replace(/\s+/g, ' ');
        found.push(`${name} (${JSON.stringify(m[0])}): …${snippet}…`);
        if (found.length > 8) break;
      }
      if (found.length > 30) break;
    }
    if (found.length) {
      total += found.length;
      failures.push({ title: page.title, found });
    }
  }
  if (failures.length) {
    console.error(`Validation FAILED: ${total} leak(s) across ${failures.length} page(s):`);
    for (const f of failures) {
      console.error(`  - ${f.title}`);
      for (const line of f.found) console.error(`      ${line}`);
    }
    process.exitCode = 1;
  } else {
    console.log(`Validation OK: 0 leaks across ${result.pages.length} pages.`);
  }
  return failures;
}

function extForMime(mime, originalName) {
  const m = String(mime || '').toLowerCase();
  if (m === 'image/jpeg' || m === 'image/jpg') return '.jpg';
  if (m === 'image/png') return '.png';
  if (m === 'video/mp4') return '.mp4';
  if (m === 'image/gif') return '.gif';
  if (m === 'image/webp') return '.webp';
  if (m === 'image/svg+xml') return '.svg';
  if (m === 'video/webm') return '.webm';
  if (m === 'audio/ogg' || m === 'audio/mpeg') return m === 'audio/mpeg' ? '.mp3' : '.ogg';
  const ext = path.extname(String(originalName || '')).toLowerCase();
  if (/^\.[a-z0-9]{2,5}$/.test(ext)) return ext;
  return '.bin';
}

function scanCategoriesFromRaw(raw) {
  const text = String(raw || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<nowiki\b[^>]*>[\s\S]*?<\/nowiki>/gi, '');
  const cats = [];
  const re = /\[\[\s*Category\s*:([^\]|]+)(?:\|[^\]]*)?\]\]/gi;
  let m;
  while ((m = re.exec(text))) {
    let cat = m[1].trim().replace(/\{\{\s*SITENAME\s*\}\}/gi, SITE.title).replace(/\{\{[^{}]*\}\}/g, '').trim();
    if (cat) cats.push(cat);
  }
  return cats;
}

function findFirstTemplateParams(raw, nameLower) {
  const s = String(raw || '');
  let i = 0;
  while (i < s.length) {
    const idx = s.indexOf('{{', i);
    if (idx < 0) return null;
    let j = idx + 2;
    let d = 1;
    while (j < s.length && d > 0) {
      if (s[j] === '{' && s[j + 1] === '{') { d++; j += 2; }
      else if (s[j] === '}' && s[j + 1] === '}') { d--; j += 2; }
      else j++;
    }
    if (d > 0) return null;
    const inner = s.slice(idx + 2, j - 2);
    const parsed = parseTemplateInner(inner);
    if (parsed.name.trim().toLowerCase() === nameLower) return parsed;
    i = j;
  }
  return null;
}

function parseNavOrder(raw) {
  const map = new Map();
  let idx = 0;
  const lines = String(raw || '').split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^(\*+)([^|]+?)(?:\|([^|]*))?$/);
    if (!m) continue;
    const depth = m[1].length;
    const target = m[2].trim();
    if (depth === 4) {
      const title = target.replace(/%23.*$/, '').trim();
      if (title && !map.has(title)) map.set(title, idx++);
    }
  }
  return map;
}

const MONTHS = {
  january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
  july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
};

function parseReleaseDate(str) {
  const s = String(str || '');
  const ym = s.match(/\b(19|20)\d{2}\b/g);
  const year = ym ? Number(ym[ym.length - 1]) : null;
  if (year === null) return { year: null, ms: NaN };
  const dm = s.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (dm) {
    const mon = MONTHS[dm[2].toLowerCase()];
    if (mon !== undefined) {
      return { year, ms: Date.UTC(Number(dm[3]), mon, Number(dm[1])) };
    }
  }
  return { year, ms: Date.UTC(year, 0, 1) };
}

function extractAlbumCoverUrl(named) {
  if (!named || named.image === undefined) return null;
  const raw = String(named.image).trim();
  if (!raw) return null;
  let fname = '';
  const lm = raw.match(/\[\[\s*(?:File|Image)\s*:\s*([^|\]]+)/i);
  if (lm) fname = lm[1].trim();
  else fname = raw.replace(/^\[\[|\]\]$/g, '').replace(/^(?:File|Image)\s*:\s*/i, '').trim();
  if (!fname) return null;
  const f = lookupFile(fname);
  return f ? f.url : null;
}

function main() {
  fs.mkdirSync(ASSET_DIR, { recursive: true });

  // ---- files & assets ----
  const filesJson = JSON.parse(fs.readFileSync(path.join(DATA, 'files.json'), 'utf8'));
  const filesOut = [];
  const usedAssetNames = new Set();
  filesJson.forEach((entry, i) => {
    const origPath = path.join(DATA, entry.file);
    let servedName;
    const titleLower = String(entry.title || '').toLowerCase();
    if (titleLower === 'file:site-background-light') servedName = 'bg-light' + extForMime(entry.mime, entry.file);
    else if (titleLower === 'file:site-background-dark') servedName = 'bg-dark' + extForMime(entry.mime, entry.file);
    else {
      const ext = extForMime(entry.mime, entry.file);
      servedName = 'file-' + String(i + 1).padStart(3, '0') + ext;
    }
    if (usedAssetNames.has(servedName)) servedName = 'file-' + String(i + 1).padStart(3, '0') + extForMime(entry.mime, entry.file);
    usedAssetNames.add(servedName);
    const dest = path.join(ASSET_DIR, servedName);
    if (fs.existsSync(origPath)) {
      let needCopy = true;
      try {
        const s1 = fs.statSync(origPath);
        if (fs.existsSync(dest)) {
          const s2 = fs.statSync(dest);
          if (s1.size === s2.size) needCopy = false;
        }
      } catch (_) { needCopy = true; }
      if (needCopy) fs.copyFileSync(origPath, dest);
    } else {
      console.warn('WARNING: missing source asset: ' + origPath);
    }
    const url = '/assets/yura-wiki/' + servedName;
    const fileRec = {
      title: entry.title,
      url,
      width: entry.width !== undefined ? entry.width : null,
      height: entry.height !== undefined ? entry.height : null,
      mime: entry.mime,
    };
    filesOut.push(fileRec);
    if (!G.fileByNorm.has(normFileTitle(entry.title))) {
      G.fileByNorm.set(normFileTitle(entry.title), fileRec);
    }
  });

  // ---- pages ----
  const pagesJson = JSON.parse(fs.readFileSync(path.join(DATA, 'pages.json'), 'utf8'));
  const rawPages = pagesJson.filter((p) => [0, 4, 8].includes(p.namespace));
  const pagesByTitle = new Map();
  const pages = [];

  for (const p of rawPages) {
    const fullPath = path.join(DATA, p.file);
    const raw = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf8') : '';
    const page = {
      title: p.title,
      ns: p.namespace,
      raw,
      isRedirect: false,
      redirectTarget: null,
      kind: 'article',
      slug: '',
      url: '',
    };
    if (p.namespace === 0 && p.title === HOME_TITLE) {
      page.kind = 'home';
      page.slug = 'home';
      page.url = '/yura/wiki/';
    } else if (p.namespace === 4) {
      page.kind = 'project';
      const name = p.title.includes(':') ? p.title.slice(p.title.indexOf(':') + 1) : p.title;
      page.slug = 'Project/' + sanitizeSegment(name);
      page.url = urlPath(page.slug);
    } else if (p.namespace === 8) {
      page.kind = 'mediawiki';
      const name = p.title.includes(':') ? p.title.slice(p.title.indexOf(':') + 1) : p.title;
      page.slug = 'MediaWiki/' + sanitizeSegment(name);
      page.url = urlPath(page.slug);
    } else {
      page.kind = 'article';
      page.slug = sanitizeSegment(p.title);
      page.url = urlPath(page.slug);
    }
    const stripped = raw.replace(/^\uFEFF/, '').trim();
    const rm = stripped.match(/^#\s*REDIRECT\s*\[\[\s*([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/i);
    if (rm && page.kind !== 'home') {
      page.isRedirect = true;
      page.kind = 'redirect';
      page.redirectTarget = rm[1].trim();
    } else if (rm && page.kind === 'home') {
      // Home page is never a redirect; ignore odd leading redirect on main page.
    }
    pages.push(page);
    if (!pagesByTitle.has(page.title)) pagesByTitle.set(page.title, page);
  }

  // Slug collision check
  const seenSlugs = new Map();
  for (const p of pages) {
    if (seenSlugs.has(p.slug)) {
      console.warn(`WARNING: slug collision "${p.slug}" between "${seenSlugs.get(p.slug)}" and "${p.title}"`);
    } else {
      seenSlugs.set(p.slug, p.title);
    }
  }

  // Title lookups
  for (const p of pages) {
    G.pageByTitle.set(p.title, p);
    if (!G.pageByNorm.has(normTitle(p.title))) G.pageByNorm.set(normTitle(p.title), p);
  }

  // Precompute heading ids/maps
  G.headingMap = new Map();
  for (const p of pages) {
    if (p.isRedirect) continue;
    if (p.ns === 8 && /^MediaWiki:(Common\.css|Wiki-navigation)$/i.test(p.title)) continue;
    G.headingMap.set(p.title, precomputeHeadings(p.raw.replace(/<!--[\s\S]*?-->/g, '')));
  }

  // Pre-scan categories used on content pages (for category links)
  for (const p of pages) {
    if (p.ns !== 0) continue;
    if (p.isRedirect) continue;
    const cats = scanCategoriesFromRaw(p.raw);
    for (const c of cats) {
      if (!G.categories.has(c)) {
        G.categories.set(c, {
          name: c,
          slug: 'Category/' + sanitizeSegment(c),
          url: urlPath('Category/' + sanitizeSegment(c)),
          pages: [],
        });
      }
    }
  }

  // Navigation order from MediaWiki:Wiki-navigation
  const navPage = pages.find((p) => p.ns === 8 && /^MediaWiki:Wiki-navigation$/i.test(p.title));
  if (navPage) G.navOrder = parseNavOrder(navPage.raw);

  // Album metadata (for discography navigation)
  for (const p of pages) {
    p.hasAlbumTemplate = false;
    p.albumParams = null;
    if (p.ns !== 0 || p.isRedirect) continue;
    if (/\{\{\s*Album\b/.test(p.raw)) {
      const parsed = findFirstTemplateParams(p.raw, 'album');
      if (parsed) {
        p.hasAlbumTemplate = true;
        p.albumParams = parsed.named;
      }
    }
  }

  // Render pages
  const SPECIAL_MW_EXCERPT = {
    'mediawiki:common.css': 'Site-wide CSS stylesheet (MediaWiki:Common.css).',
    'mediawiki:wiki-navigation': 'Site navigation configuration (MediaWiki:Wiki-navigation).',
    'mediawiki:wiki-description-site-meta': 'Site description metadata (MediaWiki:Wiki-description-site-meta).',
    'mediawiki:mainpage': 'Main page configuration (MediaWiki:Mainpage).',
  };

  for (const p of pages) {
    if (p.isRedirect) {
      const final = finalPageOf(p);
      const url = final ? final.url : null;
      const label = final ? final.title : (p.redirectTarget || '');
      const html = url
        ? `<p class="redirect-notice">This page redirects to <a class="wikilink" href="${escapeAttr(url)}">${escapeHtml(label)}</a>.</p>`
        : `<p class="redirect-notice">This page redirects to <span class="redlink" title="Not in this archive">${escapeHtml(label)}</span>.</p>`;
      p.rendered = {
        title: p.title,
        slug: p.slug,
        url: p.url,
        kind: 'redirect',
        ns: p.ns,
        html,
        toc: [],
        excerpt: final ? `Redirects to ${final.title}.` : 'Redirect.',
        categories: [],
        redirect: url,
      };
      continue;
    }

    let html = '';
    let toc = [];
    let categories = [];
    let excerpt = '';

    if (p.ns === 8 && /^MediaWiki:Common\.css$/i.test(p.title)) {
      html = `<pre class="mw-css">${escapeHtml(p.raw)}</pre>`;
    } else if (p.ns === 8 && /^MediaWiki:Wiki-navigation$/i.test(p.title)) {
      html = `<pre class="mw-wikitext">${escapeHtml(p.raw)}</pre>`;
    } else {
      const headingInfo = G.headingMap.get(p.title) || { ids: [], byText: new Map() };
      const state = {
        title: p.title,
        ns: p.ns,
        tokens: [],
        refs: [],
        refByName: new Map(),
        refCiteCount: new Map(),
        refMarkerCount: 0,
        categories: [],
        categoriesSet: new Set(),
        headingIds: headingInfo.ids,
        headingCounter: 0,
        fallbackHeadingIds: new Set(),
        toc: [],
      };
      let text = preprocess(p.raw, p, state);
      let body = renderBlocks(text, state);

      if (state.refs.length && !state.refMarkerCount) {
        const refsHeadingIndex = state.toc.findIndex((t) => t.id === 'references');
        if (refsHeadingIndex < 0) state.toc.push({ level: 2, id: 'references', text: 'References' });
        body += `<section class="references-section"><h2 id="references">References</h2>${REFS_MARK}</section>`;
        state.refMarkerCount = 1;
      }

      const refsHtml = buildRefsHtml(state);
      html = resolveTokens(body, state);
      html = html.split(REFS_MARK).join(refsHtml);
      html = resolveTokens(html, state);
      html = html.split(REFS_MARK).join('');
      html = html.trim();
      toc = state.toc;
      categories = state.categories.slice().sort(cmpText);
      const key = p.title.toLowerCase();
      excerpt = SPECIAL_MW_EXCERPT[key] !== undefined && p.ns === 8 ? SPECIAL_MW_EXCERPT[key] : makeExcerpt(html);
    }

    if (p.ns === 8 && SPECIAL_MW_EXCERPT[p.title.toLowerCase()] !== undefined) {
      excerpt = SPECIAL_MW_EXCERPT[p.title.toLowerCase()];
    }

    p.rendered = {
      title: p.title,
      slug: p.slug,
      url: p.url,
      kind: p.kind === 'home' ? 'home' : p.kind,
      ns: p.ns,
      html,
      toc,
      excerpt,
      categories,
      redirect: null,
    };
  }

  // Category memberships (ns 0, non-redirect)
  for (const p of pages) {
    if (p.ns !== 0 || p.isRedirect) continue;
    for (const c of p.rendered.categories) {
      const cat = G.categories.get(c);
      if (cat) cat.pages.push(p.title);
    }
  }
  const categoriesOut = Array.from(G.categories.values())
    .map((c) => ({
      name: c.name,
      slug: c.slug,
      url: c.url,
      pages: c.pages.slice().sort(cmpText),
    }))
    .filter((c) => c.pages.length > 0)
    .sort((a, b) => cmpText(a.name, b.name));

  // Discography navigation from album pages
  const albums = [];
  for (const p of pages) {
    if (p.ns !== 0 || p.isRedirect) continue;
    if (!p.hasAlbumTemplate) continue;
    if (!p.rendered.categories.includes('Albums')) continue;
    const params = p.albumParams || {};
    const released = params.released !== undefined ? params.released : '';
    const { year, ms } = parseReleaseDate(released);
    if (year === null) continue;
    const cover = extractAlbumCoverUrl(params);
    const navIdx = G.navOrder.has(p.title) ? G.navOrder.get(p.title) : 99999;
    albums.push({
      title: p.title,
      url: p.rendered.url,
      cover,
      year,
      ms,
      navIdx,
    });
  }
  const byYear = new Map();
  for (const a of albums) {
    if (!byYear.has(a.year)) byYear.set(a.year, []);
    byYear.get(a.year).push(a);
  }
  const discography = Array.from(byYear.keys()).sort((a, b) => a - b).map((year) => {
    const list = byYear.get(year).slice().sort((a, b) => {
      if (b.ms !== a.ms) return b.ms - a.ms;
      if (a.navIdx !== b.navIdx) return a.navIdx - b.navIdx;
      return cmpText(a.title, b.title);
    });
    return {
      year: String(year),
      albums: list.map((a) => ({ title: a.title, url: a.url, cover: a.cover })),
    };
  });

  // Output pages sorted alphabetically by title
  const pagesOut = pages
    .map((p) => p.rendered)
    .sort((a, b) => cmpText(a.title, b.title));

  const result = {
    generated: GENERATED,
    site: SITE,
    pages: pagesOut,
    categories: categoriesOut,
    files: filesOut,
    navigation: { discography },
  };

  const failures = validateOutput(result);
  fs.writeFileSync(OUT_FILE, JSON.stringify(result, null, 1) + '\n', 'utf8');

  console.log(`Wrote ${OUT_FILE}`);
  console.log(`Pages: ${result.pages.length} (home: ${pagesOut.filter((p) => p.kind === 'home').length}, articles: ${pagesOut.filter((p) => p.kind === 'article').length}, redirects: ${pagesOut.filter((p) => p.kind === 'redirect').length}, projects: ${pagesOut.filter((p) => p.kind === 'project').length}, mediawiki: ${pagesOut.filter((p) => p.kind === 'mediawiki').length})`);
  console.log(`Categories: ${result.categories.length}`);
  console.log(`Files: ${result.files.length}`);
  console.log(`Album pages in navigation: ${albums.length} across ${discography.length} years`);
  console.log(`Image occurrences: resolved ${G.imageStats.resolved}, missing ${G.imageStats.missing}${G.imageStats.missingNames.size ? ' (' + Array.from(G.imageStats.missingNames).join(', ') + ')' : ''}`);
  if (failures.length) console.error(`Validation failures on ${failures.length} page(s).`);
}

if (require.main === module) {
  main();
}
