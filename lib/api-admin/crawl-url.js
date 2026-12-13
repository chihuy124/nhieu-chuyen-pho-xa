const { requireAdmin } = require("../../lib/admin-guard");
const { buildPostPermalink } = require("../../lib/content");
const { getPost, savePost } = require("../../lib/content-store");
const { crawlArticleUrl } = require("../../lib/crawl-url");
const { json, readJson, requireMethod, requireMutationHeader } = require("../../lib/http");
const { checkRateLimit } = require("../../lib/rate-limit");

async function savePostWithFreeSlug(post, store) {
  try {
    return await store.savePost(post);
  } catch (error) {
    if (!/Slug đã được sử dụng/.test(error.message || "")) throw error;
    // Hai site khác nhau rất hay trùng slug; thêm đuôi theo ID để cùng link luôn ra cùng slug.
    const suffix = String(post.id).replace(/[^a-z0-9]/gi, "").slice(-6).toLowerCase();
    const slug = `${post.slug}-${suffix}`;
    return store.savePost({ ...post, slug, permalink: buildPostPermalink(slug, post.publishedAt) });
  }
}

function createCrawlUrlHandler(dependencies = {}) {
  const store = { getPost, savePost, ...(dependencies.store || {}) };
  const crawl = dependencies.crawlArticleUrl || crawlArticleUrl;
  const rateLimit = dependencies.checkRateLimit || checkRateLimit;
  return async function crawlUrlHandler(req, res) {
    if (
      !requireMethod(req, res, ["POST"])
      || !requireAdmin(req, res)
      || !requireMutationHeader(req, res)
    ) return;
    try {
      const ip = req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown";
      const limit = await rateLimit("admin-crawl-url", ip, 200, 60 * 60);
      if (!limit.allowed) return json(res, 429, { success: false, error: "Đã vượt giới hạn crawl link trong một giờ" });
      const body = await readJson(req);
      const url = String(body.url || "").trim();
      if (!url) throw new Error("Vui lòng dán link bài viết");
      const { post, method } = await crawl(url, { clientItem: body.item });
      const existing = await store.getPost(post.id);
      const saved = await savePostWithFreeSlug(post, store);
      return json(res, 200, {
        success: true,
        data: {
          created: !existing,
          method,
          post: { id: saved.id, title: saved.title, slug: saved.slug, permalink: saved.permalink, deletedAt: saved.deletedAt || null },
        },
      });
    } catch (error) {
      return json(res, 422, { success: false, error: error.message || "Không thể crawl link bài viết" });
    }
  };
}

module.exports = createCrawlUrlHandler();
module.exports.createCrawlUrlHandler = createCrawlUrlHandler;
