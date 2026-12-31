// Imports
const pluginEleventyNavigation = require("@11ty/eleventy-navigation");
const pluginMinifier = require("@sherby/eleventy-plugin-files-minifier");
const pluginSitemap = require("@quasibit/eleventy-plugin-sitemap");

const dateFilter = require("nunjucks-date-filter");
const { DateTime } = require("luxon");
const client = require("./src/_data/client");
const markdownLib = require("./src/config/markdown");

// Configs
const configCss = require("./src/config/css");
const configSitemap = require("./src/config/sitemap");
const configServer = require("./src/config/server");
const catalogBuild = require("./src/config/catalog-build");
const wikiBuild = require("./scripts/yura-wiki-site.cjs");

// Other
const filterPostDate = require("./src/config/postDate");
const isProduction = configServer.isProduction;

const toJsDate = (value) => (value instanceof Date ? value : new Date(value));

module.exports = function (eleventyConfig) {
    const startYear = 2022;
    const currentYear = new Date().getFullYear();

    eleventyConfig.addGlobalData("startYear", startYear);
    eleventyConfig.addGlobalData("currentYear", currentYear);

    // Add Template Formats
    eleventyConfig.addTemplateFormats("css");
    eleventyConfig.addExtension("css", configCss);

    // JS is served by passthrough copy from src/assets (no per-file template compile);
    // catalog-build still stamps public/assets/js/player.js in the after hook.

    // Add Plugins
    eleventyConfig.addPlugin(pluginEleventyNavigation);
    eleventyConfig.addPlugin(pluginSitemap, configSitemap);
    eleventyConfig.addNunjucksFilter("date", dateFilter);

    // Markdown
    eleventyConfig.setLibrary("md", markdownLib);
    eleventyConfig.ignores.add("src/assets/**/*.md");

    if (isProduction) {
        eleventyConfig.addPlugin(pluginMinifier);
    }

    // Passthrough Copy
    eleventyConfig.addPassthroughCopy("./src/assets");
    eleventyConfig.addPassthroughCopy("./src/admin");
    eleventyConfig.addPassthroughCopy("./src/_redirects");
    eleventyConfig.addPassthroughCopy("./src/sw.js");
    eleventyConfig.addPassthroughCopy("./src/timer-sw.js");

    // Add Filters
    eleventyConfig.addFilter("postDate", (value) => filterPostDate(toJsDate(value)));
    eleventyConfig.addFilter("isoDate", (value) => DateTime.fromJSDate(toJsDate(value)).toISODate());
    eleventyConfig.addFilter("rssDate", (value) => DateTime.fromJSDate(toJsDate(value)).toUTC().toRFC2822());
    eleventyConfig.addFilter("absoluteUrl", (url) => {
        if (!url) return client.domain;
        if (/^https?:\/\//i.test(url)) return url;
        return client.domain + (url.startsWith("/") ? url : `/${url}`);
    });
    eleventyConfig.addFilter("readingTime", (html) => {
        const words = String(html || "")
            .replace(/<[^>]+>/g, " ")
            .trim()
            .split(/\s+/)
            .filter(Boolean).length;
        return Math.max(1, Math.round(words / 200));
    });
    eleventyConfig.addFilter("filterByCategory", (posts, category) =>
        (posts || []).filter((p) => (p.data.category || "").toLowerCase() === String(category).toLowerCase())
    );
    eleventyConfig.addFilter("adjacentPosts", (posts, url) => {
        const idx = (posts || []).findIndex((item) => item.url === url);
        return {
            newer: idx > 0 ? posts[idx - 1] : null,
            older: idx !== -1 && idx < posts.length - 1 ? posts[idx + 1] : null,
        };
    });

    // Add Shortcodes
    eleventyConfig.addShortcode("year", () => `${new Date().getFullYear()}`);

    // Add Custom Collections
    eleventyConfig.addCollection("blog", (collectionApi) => {
        return collectionApi
            .getFilteredByGlob("src/content/blog/*.md")
            .filter((item) => !item.data.draft)
            .reverse(); // Newest first
    });

    eleventyConfig.addCollection("project", (collectionApi) => {
        return collectionApi
            .getFilteredByGlob("src/content/project/*.md")
            .filter((item) => !item.data.draft)
            .reverse(); // Newest first
    });

    eleventyConfig.addCollection("writing", (collectionApi) => {
        return [
            ...collectionApi.getFilteredByGlob("src/content/blog/*.md"),
            ...collectionApi.getFilteredByGlob("src/content/project/*.md"),
        ]
            .filter((item) => !item.data.draft)
            .sort((a, b) => b.date - a.date);
    });

    eleventyConfig.addCollection("songs", (collectionApi) => {
        return collectionApi
            .getFilteredByGlob("src/content/songs/*.md")
            .reverse(); // Reverse for newest first
    });

    // Album notes (Decap-managed) → compiled to /assets/catalogs/album-notes.json for the player
    eleventyConfig.addCollection("albumNotes", (collectionApi) => {
        return collectionApi.getFilteredByGlob("src/content/album-notes/*.md");
    });

    // After each build: shard lyrics.json into lazy-loaded per-album files + minify served catalogs.
    eleventyConfig.on("eleventy.after", async ({ dir }) => {
        const out = (dir && dir.output) || "public";
        await catalogBuild.build(out);
        // /yura/wiki/: redirect pages + client-side search index (pages themselves are rendered by yura-wiki.11ty.js)
        wikiBuild.afterBuild(out);
    });

    // Set Server Options
    eleventyConfig.setServerOptions(configServer);

    // Return Configuration
    return {
        dir: {
            input: "src",
            output: "public",
            includes: "_includes",
            data: "_data",
        },
        htmlTemplateEngine: "njk", // Use Nunjucks for HTML templates
        markdownTemplateEngine: "njk", // Use Nunjucks inside Markdown posts
    };
};
