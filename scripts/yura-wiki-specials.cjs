/* Content for the hand-written pages of /yura/wiki/: Broadcasts, Site & theme,
   All pages, Files. The archived wikitext (every other page) is rendered by
   scripts/yura-wiki/render.cjs into rendered.json. */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ARCHIVE = path.join(ROOT, 'docs', 'broadcasts', 'lv36185234');
const WIKI_SRC = path.join(__dirname, 'yura-wiki');
const REPO_BLOB = 'https://github.com/hdmquan/personal_website/blob/main/docs/broadcasts/lv36185234';

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return fallback; }
}
function archiveJson(name, fallback) {
  return readJson(path.join(ARCHIVE, 'data', name), fallback);
}

// ─────────────────────────────────────────────────────────────
// Broadcasts — lv36185234 preservation dossier (new research)
// ─────────────────────────────────────────────────────────────
function broadcastsPage() {
  const program = archiveJson('program.json', null);
  const related = archiveJson('related_programs.json', []);
  const investigation = archiveJson('investigation.json', { checks: [] });
  if (!program) {
    return {
      html: '<p>The broadcast dossier is unavailable in this build (missing <code>docs/broadcasts/lv36185234/data/program.json</code>).</p>',
      toc: [],
    };
  }
  const stats = program.statistics || {};
  const norm = (s) => String(s || '').replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim();
  const tags = (program.tags || []).map((t) => `<span class="w-tag" title="${t.type === 'category' ? 'Official category (locked)' : 'Audience tag'}">${esc(t.text)}</span>`).join('');

  const rows = related.map((r) => {
    const st = r.statistics || {};
    const date = (r.begin_jst || '').slice(0, 10);
    const title = norm(r.title);
    return `<tr>
      <td class="w-mono"><a href="https://live.nicovideo.jp/watch/${esc(r.program_id)}" target="_blank" rel="noopener noreferrer">${esc(r.program_id)}</a></td>
      <td>${esc(date)}</td>
      <td class="w-ja">${esc(title)}</td>
      <td>${esc(st.watchCount)}</td>
      <td>${esc(st.commentCount)}</td>
      <td>${esc(st.timeshiftReservationCount)}</td>
    </tr>`;
  }).join('\n');

  const checks = (investigation.checks || []).map((c) => `<tr>
      <th>${esc(c[0])}<br><span class="w-mono" style="text-transform:none;letter-spacing:0;font-weight:400">${esc(c[1])}</span></th>
      <td>${esc(c[2])}</td>
    </tr>`).join('\n');

  const html = `
<div class="w-hero">
  <p class="eyebrow">Lost media dossier · Niconico Live · 2010</p>
  <h2 id="overview" style="margin:0 0 8px;font-family:var(--serif);font-weight:400;font-size:clamp(24px,3vw,32px);line-height:1.2">歌い手：葉月ゆら と 絵師：朽木キリヒト（くろみん）が忘年会的に同人とか色々なことを雑談してます。</h2>
  <p><span class="w-mono">lv36185234</span> · 30 December 2010, 22:38–23:08 JST · a 30-minute year-end talk stream between singer <b>葉月ゆら (Hatsuki Yura)</b> and illustrator <b>朽木キリヒト / くろみん (Kuchiki Kirihito)</b>. It aired the night before Comiket 79, where Yura released <a href="/yura/wiki/ELECTRIC_GIRL/"><i>ELECTRIC GIRL</i></a> with cover art and web design by Kirihito.</p>
</div>

<div class="w-callout">
  <span class="badge">Video lost</span>
  <p><b>The stream was not archived by Niconico and no public recording has been located.</b> The program page is <span class="w-mono">ENDED</span> with no archive or timeshift fields, and <span class="w-mono">timeshiftReservationCount = 0</span>. This page preserves its metadata, context and the record of every recovery check, so that the broadcast is not forgotten and so that anyone who might still hold a private recording can identify it.</p>
</div>

<p>This article is new research compiled for the restored wiki on 2026-12-31. It is a preservation document, not a claim that footage exists.</p>

<h2 id="program">Program details</h2>
<table class="w-kv">
  <tr><th>Title (JA)</th><td class="w-ja">歌い手：葉月ゆら と 絵師：朽木キリヒト（くろみん）が忘年会的に同人とか色々なことを雑談してます。</td></tr>
  <tr><th>Title (gloss)</th><td>Singer Hatsuki Yura and illustrator Kuchiki Kirihito (Kuromin) chat year-end-party style about doujin work and various other things.</td></tr>
  <tr><th>Description (JA)</th><td class="w-ja">歌い手：葉月ゆらと絵師：朽木キリヒトが一年を振り返って雑談してますか。おとめちっくに。</td></tr>
  <tr><th>Description (gloss)</th><td>Singer Hatsuki Yura and illustrator Kuchiki Kirihito look back on the year and chat — maidenly.</td></tr>
  <tr><th>Program ID</th><td class="w-mono">lv36185234 · <a href="https://live.nicovideo.jp/watch/lv36185234" target="_blank" rel="noopener noreferrer">live.nicovideo.jp/watch/lv36185234</a></td></tr>
  <tr><th>Date &amp; time</th><td>Thursday 30 December 2010 · 22:38:01 open / 22:38:33 start / 23:08:33 end JST<br><span class="w-mono">13:38:01–14:08:33 UTC</span></td></tr>
  <tr><th>Duration</th><td>30 minutes (1,800 s — a single 30-minute user-broadcast slot)</td></tr>
  <tr><th>Broadcaster</th><td><a href="https://www.nicovideo.jp/user/13052309" target="_blank" rel="noopener noreferrer">葉月ゆら</a> (Niconico user 13052309, premium account)</td></tr>
  <tr><th>Guest</th><td>朽木キリヒト（くろみん）— illustrator; now works as 朽木苑子 / 月棘苑子</td></tr>
  <tr><th>Category</th><td class="w-ja">一般(その他) — General / Other (official, locked category)</td></tr>
  <tr><th>Status</th><td>ENDED · no archive · no timeshift · media server DMC</td></tr>
  <tr><th>Audience</th><td>59 live viewers · 88 comments · 0 timeshift reservations</td></tr>
</table>

<h3>Program tags</h3>
<p>${tags}</p>
<p style="font-size:13.5px;color:var(--muted)">Approximate glosses of the free-form audience tags: <span class="w-ja">エセ外国人？</span> “fake foreigner?” · <span class="w-ja">1枠目は音量調整が鉄板な放送</span> “volume adjustment is standard for a first slot” · <span class="w-ja">ぷん</span> “pun” · <span class="w-ja">今回は調整ほぼ不要。</span> “no adjustment needed this time”. These are viewer jokes, not facts about the stream.</p>

<h2 id="context">Context</h2>
<ul class="w-timeline">
  <li><time>2010-12-30 22:38 JST</time>Stream opens; broadcast begins at 22:38:33. 59 viewers watch live and 88 comments are posted.</li>
  <li><time>2010-12-30 23:08 JST</time>Scheduled end, 30 minutes after start. No timeshift reservations are made, so no re-watch window exists after the broadcast.</li>
  <li><time>2010-12-31</time>Comiket 79 opens. 葉月ゆら releases <a href="/yura/wiki/ELECTRIC_GIRL/"><i>ELECTRIC GIRL</i></a> (8 tracks, with Tetsushi) with cover illustration and web design by 朽木キリヒト — the year-end collaboration the two are most likely chatting around.</li>
  <li><time>2011-01-26</time>The pair's next recorded broadcast, <a href="https://live.nicovideo.jp/watch/lv38601040" target="_blank" rel="noopener noreferrer"><span class="w-mono">lv38601040</span></a> (“CD打ち合わせ” talk), also a 30-minute unarchived stream.</li>
</ul>
<p>The two also broadcast together earlier in 2010: <span class="w-mono">lv21547994</span> on 14 July, an illustration-and-chat stream (<span class="w-ja">【絵チャ中】</span>) with the same title formula. The 2009–2011 user broadcasts form a loose series of short, casual Niconico streams around Yura's doujin releases.</p>

<h2 id="status">Status of the video</h2>
<p>Niconico user broadcasts of this era were not automatically archived, and a timeshift recording only existed if viewers reserved it. This program records zero reservations. What remains is the metadata page:</p>
<ul>
  <li>Program status <span class="w-mono">ENDED</span>; the embedded JSON has no archive or timeshift fields and <span class="w-mono">timeshiftReservationCount = 0</span>.</li>
  <li>All seven related broadcasts from the same series are likewise unarchived (0 timeshift reservations each).</li>
  <li>The 88 comments were posted live; Niconico does not publicly expose old user-broadcast comments.</li>
  <li>No public copy has been found. A private recording could still exist on a participant's or viewer's old hard drive; it would not be discoverable by web search.</li>
</ul>

<h2 id="series">Related broadcasts</h2>
<table class="wikitable">
  <thead><tr><th>Program</th><th>Date (JST)</th><th>Title</th><th>Viewers</th><th>Comments</th><th>Timeshift</th></tr></thead>
  <tbody>
${rows}
  </tbody>
</table>
<p style="font-size:13.5px;color:var(--muted)">All eight broadcasts (this one and the seven above) are ENDED 30-minute user broadcasts with no archive. Raw page snapshots are saved in the site repository.</p>

<h2 id="traces">Remaining traces</h2>
<ul>
  <li><b>Program metadata</b> — <a href="https://live.nicovideo.jp/watch/lv36185234" target="_blank" rel="noopener noreferrer">live.nicovideo.jp/watch/lv36185234</a>; the raw 2026 snapshot is saved as <span class="w-mono">pages/lv36185234.html</span>.</li>
  <li><b>Official site</b> — <a href="https://hatukiyura.sakura.ne.jp/" target="_blank" rel="noopener noreferrer">hatukiyura.sakura.ne.jp</a>. A <a href="http://web.archive.org/web/20110103135729/http://hatukiyura.sakura.ne.jp/" target="_blank" rel="noopener noreferrer">January 2011 Wayback snapshot</a> preserves Yura's 2008–2011 news and diary column, which announces her Niconico streams and the “ゆらじお” MP3 radio episodes. No recording of this stream was posted there, and the old yurajio MP3 links now return 404.</li>
  <li><b>Blog</b> — <a href="https://hatukiyura.blog.fc2.com/" target="_blank" rel="noopener noreferrer">hatukiyura.blog.fc2.com</a>; the earliest surviving posts start in February 2012, so 2010–2011 entries are missing.</li>
  <li><b>Existing wikis</b> — the artist has pages on Wikipedia, Touhou Wiki and the J-pop Wiki, but none mention this stream. This restored wiki is the only page dedicated to it.</li>
</ul>

<h2 id="recovery">Recovery leads</h2>
<p>Outreach is a long shot, but it is the only remaining route. Contact details below come from public professional profiles and archived pages — verify before use, and be polite and brief.</p>
<ul>
  <li><b>葉月ゆら / Hatsuki Yura</b> — X: <a href="https://x.com/yura_hatuki" target="_blank" rel="noopener noreferrer">@yura_hatuki</a> · site: <a href="https://hatukiyura.sakura.ne.jp/" target="_blank" rel="noopener noreferrer">hatukiyura.sakura.ne.jp</a> · YouTube: <span class="w-mono">hatsukiyuradesu</span></li>
  <li><b>朽木キリヒト / 朽木苑子 (Sonoko Tsukishi)</b> — X: <a href="https://x.com/kurominxx" target="_blank" rel="noopener noreferrer">@kurominxx</a> · email listed on her archived site: <span class="w-mono">kurominxx@gmail.com</span> · Tumblr: <span class="w-mono">ashenbook.tumblr.com</span></li>
  <li><b>Niconico support</b> — a legitimate inquiry about whether any master or log survives for <span class="w-mono">lv36185234</span>. Low probability, but worth one message.</li>
</ul>

<h3>Japanese outreach template (to the artists)</h3>
<blockquote>
<p class="w-ja" style="margin:0">突然のご連絡失礼いたします。〇〇と申します。葉月ゆらさんのプロフィール記事を執筆しており、2010年12月30日22:38〜23:08にニコニコ生放送で配信された「歌い手：葉月ゆら と 絵師：朽木キリヒト（くろみん）が忘年会的に同人とか色々なことを雑談してます。」（lv36185234）についてお伺いしています。現在ニコニコ側にアーカイブは残っておらず、当時の録画・音声データをお持ちでないかと思いご連絡しました。もし個人的に保存されたものがございましたら、お譲りいただけないでしょうか。また、録画がなくても、当時の思い出やお話の内容を少し教えていただけますと大変助かります。ご多忙のところ恐れ入りますが、ご検討いただけますと幸いです。</p>
</blockquote>

<h3>Public appeal template (for social media / forums)</h3>
<blockquote>
<p class="w-ja" style="margin:0">2010年12月30日22:38〜23:08ごろのニコニコ生放送「歌い手：葉月ゆら と 絵師：朽木キリヒト（くろみん）が忘年会的に同人とか色々なことを雑談してます。」（lv36185234）の録画・音声データをご存じの方はいませんか？葉月ゆらさんのプロフィール執筆のため探しています。当時録画された方がいらっしゃいましたら、ぜひご連絡いただけると嬉しいです。 #葉月ゆら #朽木キリヒト</p>
</blockquote>

<h2 id="log">Investigation log (checked 2026-12-31)</h2>
<table class="wikitable">
  <thead><tr><th style="width:40%">Check</th><th>Result</th></tr></thead>
  <tbody>
${checks}
  </tbody>
</table>
<p style="font-size:13.5px;color:var(--muted)">The investigation is reproducible from the saved evidence: the raw HTML of all eight program pages, <span class="w-mono">program.json</span>, <span class="w-mono">related_programs.json</span>, <span class="w-mono">investigation.json</span> and a self-contained snapshot are stored in the site repository under <span class="w-mono">docs/broadcasts/lv36185234/</span> (<a href="${REPO_BLOB}/README.md" target="_blank" rel="noopener noreferrer">README</a> · <a href="${REPO_BLOB}/data/program.json" target="_blank" rel="noopener noreferrer">program.json</a> · <a href="${REPO_BLOB}/index.html" target="_blank" rel="noopener noreferrer">snapshot.html</a>).</p>
<p style="font-size:13.5px;color:var(--muted)">Fan-made preservation document. Not affiliated with Niconico, 葉月ゆら, or 朽木キリヒト. Metadata is reproduced for archival and commentary purposes.</p>`;

  return {
    html,
    toc: [
      { level: 2, id: 'overview', text: 'Overview' },
      { level: 2, id: 'program', text: 'Program details' },
      { level: 2, id: 'context', text: 'Context' },
      { level: 2, id: 'status', text: 'Status of the video' },
      { level: 2, id: 'series', text: 'Related broadcasts' },
      { level: 2, id: 'traces', text: 'Remaining traces' },
      { level: 2, id: 'recovery', text: 'Recovery leads' },
      { level: 2, id: 'log', text: 'Investigation log' },
    ],
  };
}

// ─────────────────────────────────────────────────────────────
// Site & theme — what was preserved of the Fandom theme
// ─────────────────────────────────────────────────────────────
function readVendored(rel) {
  try { return fs.readFileSync(path.join(WIKI_SRC, 'data', rel), 'utf8'); } catch (e) { return null; }
}

function themePage(rendered) {
  let commonCss = readVendored('latest-wikitext/8/MediaWiki_Common.css.wiki');
  let navRaw = readVendored('latest-wikitext/8/MediaWiki_Wiki-navigation.wiki');
  const page = (title) => (rendered.pages || []).find((p) => p.title === title);
  const link = (title, label) => {
    const p = page(title);
    return p ? `<a href="${esc(p.url)}">${esc(label || title)}</a>` : `<span class="w-mono">${esc(title)}</span>`;
  };
  const files = rendered.files || [];
  const bgLight = files.find((f) => /bg-light|Site-background-light/.test(f.url + ' ' + f.title));
  const bgDark = files.find((f) => /bg-dark|Site-background-dark/.test(f.url + ' ' + f.title));

  const html = `
<div class="w-hero">
  <p class="eyebrow">Restoration notes</p>
  <p>The original <b>Yura Hatsuki Wiki</b> was a Fandom wiki built and written by its owner, then closed and removed from Fandom in 2026. This site restores its content from the private MediaWiki snapshot. This page records what the snapshot preserved of the wiki's <b>theme and site configuration</b> — and what it did not.</p>
</div>

<h2 id="preserved">What the snapshot preserved</h2>
<table class="w-kv">
  <tr><th>Theme backgrounds</th><td><span class="w-mono">File:Site-background-light</span> and <span class="w-mono">File:Site-background-dark</span> — two 2880 × 656 PNG banner images (line-art on purple, and magenta line-art on black). They are restored here as the page backdrop for light and dark mode.</td></tr>
  <tr><th>Site CSS</th><td>${link('MediaWiki:Common.css')} — a small stylesheet for the <span class="w-mono">.inputbox-gallery</span> layout used on the home page.</td></tr>
  <tr><th>Navigation</th><td>${link('MediaWiki:Wiki-navigation')} — the full sidebar tree: a year-by-year list of every album, plus links to video, radio and community pages. The restored sidebar uses the same discography grouping.</td></tr>
  <tr><th>Main page title</th><td>${link('MediaWiki:Mainpage')} → the wiki's main page, <a href="/yura/wiki/">Yura Hatsuki Wiki</a>.</td></tr>
  <tr><th>Site description</th><td>${link('MediaWiki:Wiki-description-site-meta')} — the meta description field.</td></tr>
  <tr><th>Policies</th><td>${link('Yura Hatsuki Wiki:Wiki rules', 'Wiki rules')} · ${link('Yura Hatsuki Wiki:Policies', 'Policies')} · ${link('Yura Hatsuki Wiki:Accessibility checklist', 'Accessibility checklist')}</td></tr>
</table>

<h2 id="backgrounds">The archived theme backgrounds</h2>
<div class="w-theme-swatch">
  <figure>
    <img src="${esc(bgLight ? bgLight.url : '/assets/yura-wiki/bg-light.png')}" alt="Archived Fandom light-theme background: gold line drawings on deep purple" loading="lazy" width="2880" height="656">
    <figcaption><b>Site-background-light</b> — 2880 × 656, gold line-art (Zelda, Harry Potter, Lord of the Rings, Star Trek, Back to the Future, Star Wars, Pokémon, Duff, Slurm and more) on deep purple. Shown as the light-theme backdrop on this wiki.</figcaption>
  </figure>
  <figure>
    <img src="${esc(bgDark ? bgDark.url : '/assets/yura-wiki/bg-dark.png')}" alt="Archived Fandom dark-theme background: magenta line drawings on black" loading="lazy" width="2880" height="656">
    <figcaption><b>Site-background-dark</b> — 2880 × 656, the same line-art in magenta on black. Shown as the dark-theme backdrop (toggle ☾ in the top bar).</figcaption>
  </figure>
</div>
<p>The snapshot does not contain Fandom's ThemeDesigner settings themselves (the colour tokens, wordmark, favicon and skin CSS are stored in Fandom's theme service, not in the XML/wikitext dump). For the rest of the theme this restoration adapts the palette and typography of the <a href="/yura/">/yura/ archive player</a> — parchment, verdigris and brass in light mode, black-green and gold in dark mode — so the wiki and player read as one site. The archived backgrounds are used unchanged.</p>

<h2 id="css">MediaWiki:Common.css</h2>
<pre><code>${esc(commonCss == null ? '/* MediaWiki:Common.css was not found in the snapshot data. */' : commonCss.trim())}</code></pre>

<h2 id="navigation">MediaWiki:Wiki-navigation</h2>
<p>The original sidebar tree (Fandom's <span class="w-mono">*</span> / <span class="w-mono">**</span> bullet syntax), kept verbatim for reference. Percent-encoded anchors in the source point at tabber sections of the Discography page.</p>
<details>
  <summary>Show the archived navigation tree</summary>
  <pre><code>${esc(navRaw == null ? 'MediaWiki:Wiki-navigation was not found in the snapshot data.' : navRaw.trim())}</code></pre>
</details>

<h2 id="missing">What was not preserved</h2>
<ul>
  <li><b>Fandom ThemeDesigner configuration</b> — exact theme colours, wordmark, community favicon (a <span class="w-mono">File:Favicon.ico</span> is referenced in the page list but its binary was not in the file dump).</li>
  <li><b>Site favicon/wordmark images</b> — not present among the 185 archived files.</li>
  <li><b>Fandom skin CSS/JS</b> — only <span class="w-mono">MediaWiki:Common.css</span> was archived; the site-wide Fandom skin is proprietary and not self-hostable anyway.</li>
  <li><b>Interactive widgets</b> — Fandom's <span class="w-mono">inputbox</span> elements and the default-ns2016 template styles have no equivalent in the static pages; their visible content is restored, their editing controls are not.</li>
</ul>

<h2 id="restoration">How this restoration works</h2>
<ul>
  <li>All 244 main-namespace pages, the 3 project pages and the 4 MediaWiki pages from the snapshot are rendered to static HTML by a build script (<span class="w-mono">scripts/yura-wiki/render.cjs</span>); no database or PHP is required.</li>
  <li>The archived Fandom infobox/track-listing templates (<span class="w-mono">Album</span>, <span class="w-mono">Tracks</span>, <span class="w-mono">Infobox song</span>, <span class="w-mono">Guest release</span>) are reproduced as static HTML with the same fields.</li>
  <li>All 185 archived images are served locally from <span class="w-mono">/assets/yura-wiki/</span>; nothing is hot-linked from Fandom.</li>
  <li>Redirects from the old wiki are kept as redirect pages, and every page is listed in the sitemap and the client-side search index.</li>
  <li>New pages added on restoration: <a href="/yura/wiki/Broadcasts/">Broadcasts</a> (the 2010 <span class="w-mono">lv36185234</span> dossier), <a href="/yura/wiki/Files/">Files</a>, <a href="/yura/wiki/All_pages/">All pages</a> and this page.</li>
</ul>

<h2 id="licence">Credit &amp; licence</h2>
<p>The archived text is the work of the Yura Hatsuki Wiki's author and contributors. Fandom wiki text is generally published under <a href="https://www.fandom.com/licensing" target="_blank" rel="noopener noreferrer">CC BY-SA 3.0</a> unless otherwise noted; this restoration keeps that attribution. Cover art, lyrics and images remain the property of 葉月ゆら / Quartier Latin and the respective illustrators and labels. This is a fan preservation project, not affiliated with Fandom, Niconico, or the artist.</p>`;

  return {
    html,
    toc: [
      { level: 2, id: 'preserved', text: 'What the snapshot preserved' },
      { level: 2, id: 'backgrounds', text: 'The archived theme backgrounds' },
      { level: 2, id: 'css', text: 'MediaWiki:Common.css' },
      { level: 2, id: 'navigation', text: 'MediaWiki:Wiki-navigation' },
      { level: 2, id: 'missing', text: 'What was not preserved' },
      { level: 2, id: 'restoration', text: 'How this restoration works' },
      { level: 2, id: 'licence', text: 'Credit & licence' },
    ],
  };
}

// ─────────────────────────────────────────────────────────────
// All pages — grouped index
// ─────────────────────────────────────────────────────────────
const MAIN_CATS = ['Albums', 'Songs', 'Collaborations', 'Guest releases', 'Music circles', 'Musical groups', 'Vocalists', 'Game music', 'Early web works', 'Radio programmes', 'Websites', 'Yura Hatsuki'];

function allPagesPage(items, categories, extras) {
  const articles = items.filter((p) => p.kind === 'article');
  const hasCat = (p, c) => (p.categories || []).includes(c);
  const albumish = articles.filter((p) => hasCat(p, 'Albums') || hasCat(p, 'Guest releases'));
  const songish = articles.filter((p) => !albumish.includes(p) && hasCat(p, 'Songs'));
  const collab = articles.filter((p) => !albumish.includes(p) && !songish.includes(p) && MAIN_CATS.some((c) => hasCat(p, c)));
  const other = articles.filter((p) => !albumish.includes(p) && !songish.includes(p) && !collab.includes(p));
  const byTitle = (a, b) => a.title.localeCompare(b.title, 'en', { numeric: true, sensitivity: 'base' });
  const list = (arr) => `<ul class="w-index-list">${arr.slice().sort(byTitle).map((p) => `<li><a href="${esc(p.url)}">${esc(p.title)}</a></li>`).join('')}</ul>`;
  const group = (id, title, arr) => arr.length ? `<section class="w-index-group"><h2 id="${id}">${esc(title)} <span class="w-mono" style="font-family:var(--mono);font-size:11px;color:var(--muted);letter-spacing:.08em">${arr.length}</span></h2>${list(arr)}</section>` : '';
  const projects = items.filter((p) => p.kind === 'project');
  const mw = items.filter((p) => p.kind === 'mediawiki');
  const cats = categories.slice().sort((a, b) => a.name.localeCompare(b.name));
  const catList = cats.map((c) => `<li><a href="${esc(c.url)}">${esc(c.name)}</a> <span class="w-mono" style="color:var(--muted)">(${c.pages.length})</span></li>`).join('');
  const html = `
<p>Every page in the restored wiki, grouped for browsing. There are <b>${articles.length}</b> encyclopedia articles, ${projects.length} project pages, ${mw.length} MediaWiki pages, ${cats.length} categories and ${extras.length} restoration pages. Use <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd>-style search in the top bar (or press <kbd>/</kbd>) to search titles and summaries.</p>
${group('albums', 'Albums & releases', albumish)}
${group('songs', 'Songs', songish)}
${group('collabs', 'Collaborations, circles & people', collab)}
${group('other', 'Other articles', other)}
${group('project', 'Project pages', projects)}
${group('mediawiki', 'MediaWiki pages', mw)}
<section class="w-index-group"><h2 id="special">Restoration pages</h2><ul class="w-index-list">${extras.map((p) => `<li><a href="${esc(p.url)}">${esc(p.title)}</a></li>`).join('')}</ul></section>
<section class="w-index-group"><h2 id="categories">Categories</h2><ul class="w-index-list">${catList}</ul></section>
<p style="font-size:13px;color:var(--muted)">${items.filter((p) => p.kind === 'redirect' || p.redirect).length ? '' : ''}Redirects from the original wiki are preserved as automatic redirects. Pages are counted once; a page in several categories appears in the first matching group.</p>`;
  return {
    html,
    toc: [
      { level: 2, id: 'albums', text: 'Albums & releases' },
      { level: 2, id: 'songs', text: 'Songs' },
      { level: 2, id: 'collabs', text: 'Collaborations, circles & people' },
      { level: 2, id: 'special', text: 'Restoration pages' },
      { level: 2, id: 'categories', text: 'Categories' },
    ],
  };
}

// ─────────────────────────────────────────────────────────────
// Files — everything in the archive's file namespace
// ─────────────────────────────────────────────────────────────
function filesPage(filesInfo) {
  const imgs = (filesInfo || []).filter((f) => !String(f.mime || '').startsWith('video/'));
  const vids = (filesInfo || []).filter((f) => String(f.mime || '').startsWith('video/'));
  const card = (f) => `<figure class="wiki-image" style="margin:0;display:block">
      <a href="${esc(f.url)}" target="_blank" rel="noopener noreferrer"><img src="${esc(f.url)}" alt="${esc(f.title)}" loading="lazy"${f.width ? ` width="${esc(f.width)}" height="${esc(f.height || '')}"` : ''}></a>
      <figcaption><b>${esc(String(f.title).replace(/^File:/, ''))}</b>${f.width ? `<br><span class="w-mono">${esc(f.width)} × ${esc(f.height)}</span>` : ''}</figcaption>
    </figure>`;
  const html = `
<p>All <b>${(filesInfo || []).length}</b> files preserved from the Yura Hatsuki Wiki: album and guest-release covers, blog illustrations, and the two site theme backgrounds. Images are served locally from <span class="w-mono">/assets/yura-wiki/</span>. Click any image to open it full size.</p>
<h2 id="gallery">Image gallery</h2>
<div class="gallery">${imgs.map(card).join('\n')}</div>
${vids.length ? `<h2 id="video">Video</h2><ul>${vids.map((f) => `<li><a href="${esc(f.url)}">${esc(f.title)}</a> <span class="w-mono">(${esc(f.mime)})</span></li>`).join('')}</ul>` : ''}`;
  return {
    html,
    toc: [{ level: 2, id: 'gallery', text: 'Image gallery' }].concat(vids.length ? [{ level: 2, id: 'video', text: 'Video' }] : []),
  };
}

module.exports = { broadcastsPage, themePage, allPagesPage, filesPage, esc };
