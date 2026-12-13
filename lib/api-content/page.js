const { renderArticlePage } = require("../../lib/article-page");
const { getPostBySlug, getRecentPublishedPosts, getSettings } = require("../../lib/content-store");
const { renderInAppEscapePage } = require("../../lib/in-app-escape-page");
const { publicOrigin } = require("../../lib/public-origin");
const { isInAppBrowserUserAgent, isMobileUserAgent } = require("../../lib/user-agent");
const { promoPreconnectOrigins } = require("../../lib/promo");

module.exports = async (req, res) => {
  const slug = String(req.query?.slug || "").trim();
  const [post, settings, recentPosts] = await Promise.all([
    getPostBySlug(slug),
    getSettings(),
    getRecentPublishedPosts(6).catch(() => []),
  ]);
  if (!post || post.status !== "published") {
    res.statusCode = 404;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    return res.end('<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><title>Không tìm thấy bài viết</title></head><body><h1>Không tìm thấy bài viết</h1><p><a href="/">Về trang chủ</a></p></body></html>');
  }
  const canonicalUrl = `${publicOrigin(req)}${post.permalink}`;
  const userAgent = req.headers["user-agent"] || "";
  // Chỉ máy di động mới thấy banner, máy tính khỏi tốn một lượt bắt tay vô ích.
  const preconnectOrigins = isMobileUserAgent(userAgent) ? promoPreconnectOrigins(settings) : [];
  const html = isInAppBrowserUserAgent(userAgent)
    ? renderInAppEscapePage({ post, settings, canonicalUrl })
    : renderArticlePage({ post, settings, canonicalUrl, preconnectOrigins, relatedPosts: recentPosts });
  res.statusCode = 200;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "private, no-store");
  res.setHeader("vary", "User-Agent");
  res.setHeader("x-content-type-options", "nosniff");
  return res.end(html);
};
