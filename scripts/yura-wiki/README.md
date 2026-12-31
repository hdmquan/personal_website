# Yura Hatsuki Wiki restore tooling

Dependency-free CommonJS renderer that turns the archived Fandom (MediaWiki) wikitext into the static wiki data consumed by the Eleventy site.

## Contents

- `data/` — vendored snapshot: `latest-wikitext/`, `pages.json`, `files.json`, and `files/` (all 185 archived media files). The site build no longer needs the sibling archive directory.
- `render.cjs` — renderer and CLI.
- `rendered.json` — generated output (`site`, `pages`, `categories`, `files`, `navigation`).
- Assets are synced to `src/assets/yura-wiki/` as ASCII-safe names: `file-003.jpg` … `file-185.*` (extension chosen from MIME type), plus `bg-light.png` and `bg-dark.png` for the Fandom site backgrounds.

## Re-run

```sh
node scripts/yura-wiki/render.cjs
```

The command is deterministic: it rewrites `rendered.json` (fixed `generated` timestamp) and copies any missing/changed assets into `src/assets/yura-wiki/`. It also runs a built-in leak validator and exits non-zero if any page leaks `{{ }}`, `[[ ]]`, `<ref>`, table syntax, raw `File:` links, `#REDIRECT`, `<spotify>`, `<mainpage-…>`, `<gallery>`, `<references>`, or `<infobox>` (code/pre examples are ignored).

## What is rendered

- **Included namespaces:** 0 (244 pages: home, 196 articles, 47 redirects), 4 (3 project pages → `/yura/wiki/Project/<name>/`), 8 (4 MediaWiki pages → `/yura/wiki/MediaWiki/<name>/`). Home is `Yura Hatsuki Wiki` → `/yura/wiki/` (`slug: home`); `Main Page` and `Yura Hatsuki` redirect there.
- **Excluded:** namespace 6 (File description pages), 10 (templates), 14 (category pages), 828 (modules), 502 (Blog) and 2900 (Map) junk. Templates are not expanded generically Lua-style; only the concrete templates used on content pages are handled.
- **Constructs supported:** headings with unique kebab-case/section-N ids and TOC, paragraphs, lists, definition lists, wikitables (attributes/captions/rowspan/colspan), galleries (packed grids, captions with links/`<br>`, `link=`), internal/external links and redlinks, inline images/video with size/thumb/align/caption/`alt=`/`link=` parsing, named/unnamed references with reuse and back-links, `<nowiki>`/`<code>`, HTML entities, magic words, comments, `#REDIRECT`, `#ev` YouTube (no-cookie iframe) / SoundCloud (link), `<spotify>` (lazy embed iframe), raw Fandom `<infobox>` on the home page, and `Album`, `Tracks`, `Infobox song`, `Guest release`, `Heading`, `Quote`, `Hatnote`/`About`, `Navbox`, `SITENAME`, `DISPLAYTITLE`, `DEFAULTSORT`.
- **Categories:** collected from `[[Category:…]]` on ns 0 pages (redirects excluded); category pages are virtual entries in `categories` at `/yura/wiki/Category/<Name>/`.
- **Navigation discography:** derived from ns 0 pages that use `{{Album}}` and belong to `Category:Albums` (108 albums; `Brilliant Orange`/`Prism` use `{{Album}}` but are guest/collab releases, not in `Category:Albums`). Grouped by release year ascending from the `released` field; within a year sorted by date descending with tie-breaks from `MediaWiki:Wiki-navigation` order. `cover` is the served URL of the album's `image` field (or `null` if missing).
- **Missing media:** if a referenced file is absent from the archive (one occurrence: `File:Yurajio1 Flash animation.mp4`), a caption/placeholder is rendered with no broken `<img>`.
