const { requireMethod } = require("../../lib/http");
const { publicOrigin } = require("../../lib/public-origin");
const { renderRobotsTxt } = require("../../lib/seo");

module.exports = async (req, res) => {
  if (!requireMethod(req, res, ["GET", "HEAD"])) return;
  const body = renderRobotsTxt(publicOrigin(req));
  res.statusCode = 200;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.setHeader("cache-control", "public, max-age=3600, s-maxage=86400");
  res.setHeader("x-content-type-options", "nosniff");
  return res.end(req.method === "HEAD" ? "" : body);
};
