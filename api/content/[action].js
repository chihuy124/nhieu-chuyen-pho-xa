const { createRouteDispatcher } = require("../../lib/route-dispatch");

module.exports = createRouteDispatcher({
  home: require("../../lib/api-content/home"),
  llms: require("../../lib/api-content/llms"),
  page: require("../../lib/api-content/page"),
  post: require("../../lib/api-content/post"),
  posts: require("../../lib/api-content/posts"),
  promo: require("../../lib/api-content/promo"),
  "promo-click": require("../../lib/api-content/promo-click"),
  "promo-target": require("../../lib/api-content/promo-target"),
  robots: require("../../lib/api-content/robots"),
  rss: require("../../lib/api-content/rss"),
  settings: require("../../lib/api-content/settings"),
  sitemap: require("../../lib/api-content/sitemap"),
});
