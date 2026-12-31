/* /yura/wiki/* — one Eleventy template renders every restored wiki page from
   src/_data/wiki.js (which reads scripts/yura-wiki/rendered.json).
   One paginated page per item; sitemap-tagged so every article is indexed. */
const { renderWikiPage } = require("../scripts/yura-wiki-site.cjs");

module.exports = class YuraWiki {
    data() {
        return {
            layout: false,
            tags: ["sitemap"],
            pagination: {
                data: "wiki.pageItems",
                size: 1,
                alias: "item",
            },
            permalink: (data) => data.item.outputPath,
        };
    }

    render(data) {
        return renderWikiPage(data.item, data.wiki);
    }
};
