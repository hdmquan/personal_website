const MarkdownIt = require("markdown-it");

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

const COMMON_NUM = "\\b\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b";

const LANGS = {
    python: [
        { cls: "s", re: "[rRbBuUfF]?(?:\"\"\"[\\s\\S]*?\"\"\"|'''[\\s\\S]*?''')" },
        { cls: "s", re: "[rRbBuUfF]?(?:\"(?:[^\"\\\\\\n]|\\\\.)*\"|'(?:[^'\\\\\\n]|\\\\.)*')" },
        { cls: "c", re: "#[^\\n]*" },
        {
            cls: "k",
            re: "\\b(?:def|return|import|from|as|if|elif|else|for|while|in|not|and|or|is|None|True|False|class|with|try|except|finally|raise|yield|lambda|async|await|pass|break|continue|assert|global|nonlocal|del)\\b",
        },
        { cls: "n", re: COMMON_NUM },
    ],
    js: [
        { cls: "s", re: "`(?:[^`\\\\]|\\\\.)*`|\"(?:[^\"\\\\\\n]|\\\\.)*\"|'(?:[^'\\\\\\n]|\\\\.)*'" },
        { cls: "c", re: "//[^\\n]*|/\\*[\\s\\S]*?\\*/" },
        {
            cls: "k",
            re: "\\b(?:const|let|var|function|return|if|else|for|while|of|in|new|class|extends|import|from|export|default|async|await|try|catch|finally|throw|typeof|instanceof|this|null|undefined|true|false|void|switch|case|break|continue)\\b",
        },
        { cls: "n", re: COMMON_NUM },
    ],
    bash: [
        { cls: "s", re: "\"(?:[^\"\\\\\\n]|\\\\.)*\"|'[^'\\n]*'" },
        { cls: "c", re: "#[^\\n]*" },
        { cls: "k", re: "\\b(?:if|then|elif|else|fi|for|do|done|while|in|case|esac|function|export|local|return)\\b" },
        { cls: "n", re: "\\b(?:npm|npx|node|git|curl|cd|python3?|pip3?|sass|eleventy|mkdir|rm|cp)\\b" },
    ],
    json: [
        { cls: "k", re: "\"(?:[^\"\\\\]|\\\\.)*\"(?=\\s*:)" },
        { cls: "s", re: "\"(?:[^\"\\\\]|\\\\.)*\"" },
        { cls: "k", re: "\\b(?:true|false|null)\\b" },
        { cls: "n", re: "-?\\b\\d+(?:\\.\\d+)?\\b" },
    ],
    yaml: [
        { cls: "s", re: "\"(?:[^\"\\\\\\n]|\\\\.)*\"|'[^'\\n]*'" },
        { cls: "c", re: "#[^\\n]*" },
        { cls: "k", re: "^\\s*[\\w-]+(?=\\s*:)" },
        { cls: "k", re: "\\b(?:true|false|null)\\b" },
        { cls: "n", re: COMMON_NUM },
    ],
    sql: [
        { cls: "s", re: "'(?:[^'\\n]|'')*'" },
        { cls: "c", re: "--[^\\n]*" },
        {
            cls: "k",
            re: "\\b(?:SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|AS|AND|OR|NOT|NULL|JOIN|LEFT|RIGHT|INNER|ON|GROUP|BY|ORDER|LIMIT|COUNT|SUM|AVG)\\b",
        },
        { cls: "n", re: COMMON_NUM },
    ],
};

const ALIASES = {
    py: "python",
    python3: "python",
    javascript: "js",
    jsx: "js",
    ts: "js",
    typescript: "js",
    tsx: "js",
    sh: "bash",
    shell: "bash",
    console: "bash",
    zsh: "bash",
    yml: "yaml",
    postgres: "sql",
    postgresql: "sql",
};

const compiled = Object.create(null);

function highlighterFor(lang) {
    const key = ALIASES[lang] || lang;
    if (key in compiled) return compiled[key];
    const specs = LANGS[key];
    if (!specs) {
        compiled[key] = null;
        return null;
    }
    const flags = key === "sql" || key === "yaml" ? "gm" : "g";
    const source = specs.map((s, i) => `(?<g${i}>${s.re})`).join("|");
    compiled[key] = { specs, regex: new RegExp(source, flags) };
    return compiled[key];
}

function highlightCode(code, lang) {
    const spec = highlighterFor(lang);
    if (!spec) return escapeHtml(code);
    let out = "";
    let last = 0;
    for (const m of code.matchAll(spec.regex)) {
        out += escapeHtml(code.slice(last, m.index));
        let cls = "n";
        for (let i = 0; i < spec.specs.length; i++) {
            if (m.groups[`g${i}`] !== undefined) {
                cls = spec.specs[i].cls;
                break;
            }
        }
        out += `<span class="tok-${cls}">${escapeHtml(m[0])}</span>`;
        last = m.index + m[0].length;
    }
    out += escapeHtml(code.slice(last));
    return out;
}

const md = new MarkdownIt({
    html: true,
    linkify: true,
});

md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const rawInfo = (token.info || "").trim();
    const rawLang = rawInfo.split(/\s+/)[0] || "code";
    const safeLang = rawLang.replace(/[^\w+#.-]/g, "") || "code";
    const code = token.content.replace(/\n$/, "");
    const body = highlightCode(code, rawLang.toLowerCase());
    return `<div class="code-block"><div class="code-bar"><span>${escapeHtml(rawLang)}</span><button type="button" class="code-copy" data-copy aria-label="Copy code to clipboard">Copy</button></div><pre><code class="language-${escapeHtml(safeLang)}">${body}</code></pre></div>\n`;
};

md.renderer.rules.table_open = (tokens, idx, options, env, self) =>
    `<div class="table-wrap">${self.renderToken(tokens, idx, options)}`;
md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
    `${self.renderToken(tokens, idx, options)}</div>`;

md.core.ruler.push("heading_anchors", (state) => {
    const seen = Object.create(null);
    for (let i = 0; i < state.tokens.length; i++) {
        const token = state.tokens[i];
        if (token.type !== "heading_open" || !/^h[23]$/.test(token.tag)) continue;
        const inline = state.tokens[i + 1];
        if (!inline || inline.type !== "inline") continue;
        const text = (inline.children || [])
            .filter((c) => c.type === "text" || c.type === "code_inline")
            .map((c) => c.content)
            .join("");
        const base =
            text
                .toLowerCase()
                .trim()
                .replace(/[^\w\s-]/g, "")
                .replace(/[\s_]+/g, "-")
                .replace(/^-+|-+$/g, "") || "section";
        const count = seen[base] || 0;
        seen[base] = count + 1;
        const id = count ? `${base}-${count + 1}` : base;
        token.attrSet("id", id);
        const anchor = new state.Token("html_inline", "", 0);
        anchor.content = `<a class="h-anchor" href="#${id}" aria-label="Link to this section">#</a>`;
        inline.children.push(anchor);
    }
});

module.exports = md;
