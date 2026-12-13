const { getSettings, listPublishedFeed } = require("../../lib/content-store");
const { requireMethod } = require("../../lib/http");
const { publicOrigin } = require("../../lib/public-origin");
const { renderLlmsTxt } = require("../../lib/seo");

module.exports = async (req, res) => {
  if (!requireMethod(req, res, ["GET", "HEAD"])) return;
  try {
    const [settings, posts] = await Promise.all([getSettings(), listPublishedFeed(50)]);
    const body = renderLlmsTxt({ posts, settings, origin: publicOrigin(req) });
    res.statusCode = 200;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.setHeader("cache-control", "public, max-age=300, s-maxage=300, stale-while-revalidate=1800");
    res.setHeader("x-content-type-options", "nosniff");
    return res.end(req.method === "HEAD" ? "" : body);
  } catch (_error) {
    res.statusCode = 500;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    return res.end("Không thể tạo llms.txt");
  }
};
