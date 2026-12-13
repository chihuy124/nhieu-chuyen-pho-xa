const { listPosts, getSettings } = require("../../lib/content-store");
const { renderHomePage } = require("../../lib/home-page");
const { requireMethod } = require("../../lib/http");
const { publicOrigin } = require("../../lib/public-origin");

module.exports = async (req, res) => {
  if (!requireMethod(req, res, ["GET", "HEAD"])) return;
  try {
    const page = Math.max(1, Number(req.query?.page) || 1);
    const [settings, data] = await Promise.all([
      getSettings(),
      listPosts({ page, limit: 12, publishedOnly: true }),
    ]);
    const origin = publicOrigin(req);
    const html = renderHomePage({ ...data, settings, origin });
    res.statusCode = 200;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("cache-control", "public, max-age=60, s-maxage=60, stale-while-revalidate=300");
    res.setHeader("x-content-type-options", "nosniff");
    return res.end(req.method === "HEAD" ? "" : html);
  } catch (_error) {
    res.statusCode = 500;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    return res.end('<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Tạm thời không thể tải trang</title></head><body><h1>Tạm thời không thể tải trang</h1></body></html>');
  }
};
