// Imports
const pluginEleventyNavigation = require("@11ty/eleventy-navigation");
const pluginMinifier = require("@sherby/eleventy-plugin-files-minifier");
const pluginSitemap = require("@quasibit/eleventy-plugin-sitemap");

const dateFilter = require("nunjucks-date-filter");

// Configs
const configCss = require("./src/config/css");
const configJs = require("./src/config/javascript");
const configSitemap = require("./src/config/sitemap");
const configServer = require("./src/config/server");
const catalogBuild = require("./src/config/catalog-build");

// Other
const filterPostDate = require("./src/config/postDate");
const isProduction = configServer.isProduction;

module.exports = function (eleventyConfig) {
    const startYear = 2022;
    const currentYear = new Date().getFullYear();

    eleventyConfig.addGlobalData("startYear", startYear);
    eleventyConfig.addGlobalData("currentYear", currentYear);

    // Add Template Formats
    eleventyConfig.addTemplateFormats("css");
    eleventyConfig.addExtension("css", configCss);

    eleventyConfig.addTemplateFormats("js");
    eleventyConfig.addExtension("js", configJs);

    // Add Plugins
    eleventyConfig.addPlugin(pluginEleventyNavigation);
    eleventyConfig.addPlugin(pluginSitemap, configSitemap);
    eleventyConfig.addNunjucksFilter("date", dateFilter);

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
    eleventyConfig.addFilter("postDate", filterPostDate);

    // Add Shortcodes
    eleventyConfig.addShortcode("year", () => `${new Date().getFullYear()}`);

    // Add Custom Collections
    eleventyConfig.addCollection("blog", (collectionApi) => {
        return collectionApi
            .getFilteredByGlob("src/content/blog/*.md")
            .reverse(); // Reverse for newest first
    });

    eleventyConfig.addCollection("project", (collectionApi) => {
        return collectionApi
            .getFilteredByGlob("src/content/project/*.md")
            .reverse(); // Reverse for newest first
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
        await catalogBuild.build((dir && dir.output) || "public");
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
    };
};
