/* Global data for /yura/wiki/ — built from the restored wikitext snapshot
   (scripts/yura-wiki/rendered.json) plus the hand-written restoration pages. */
const { buildSite } = require("../../scripts/yura-wiki-site.cjs");

module.exports = () => {
    const { site, pageItems, nav, searchItems, redirects, rendered, files, categoryUrls } = buildSite();
    return { site, pageItems, nav, searchItems, redirects, rendered, files, categoryUrls };
};
