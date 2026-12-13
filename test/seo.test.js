const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  buildArticleJsonLd,
  buildHomeJsonLd,
  deriveDescription,
  extractFaqPairs,
  renderLlmsTxt,
  renderRobotsTxt,
  renderRssXml,
  renderSitemapXml,
  serializeJsonLd,
} = require("../lib/seo");
const { renderArticlePage } = require("../lib/article-page");
const { renderHomePage } = require("../lib/home-page");
const homeHandler = require("../lib/api-content/home");
const robotsHandler = require("../lib/api-content/robots");
const sitemapHandler = require("../lib/api-content/sitemap");
const rssHandler = require("../lib/api-content/rss");
const llmsHandler = require("../lib/api-content/llms");
const pageHandler = require("../lib/api-content/page");
const { createMemoryKv } = require("../lib/kv");
const {
  clearRecentPostsCache,
  deletePost,
  getRecentPublishedPosts,
  listPublishedFeed,
  savePost,
  saveSettings,
  DEFAULT_SETTINGS,
} = require("../lib/content-store");

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    getHeader(name) { return this.headers[name.toLowerCase()]; },
    end(value = "") { this.body += value; },
  };
}

function mockReq(method = "GET", query = {}) {
  return {
    method,
    query,
    headers: { host: "example.test", "x-forwarded-proto": "https", "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" },
  };
}

test("JSON-LD serializer neutralizes script breakouts and builds NewsArticle, VideoObject, Breadcrumb and FAQ graphs", () => {
  assert.doesNotMatch(serializeJsonLd({ text: "</script><img src=x>" }), /<\/script>/);

  const faqHtml = "<h2>Sự việc xảy ra ở đâu?</h2><p>Sự việc xảy ra tại khu vực trung tâm thành phố vào sáng nay.</p><h3>Không phải câu hỏi</h3><p>Bỏ qua đoạn này.</p><h3>Ai đã có mặt tại hiện trường?</h3><p>Lực lượng chức năng và người dân địa phương đã có mặt xử lý.</p>";
  const pairs = extractFaqPairs(faqHtml);
  assert.equal(pairs.length, 2);
  assert.equal(pairs[0].question, "Sự việc xảy ra ở đâu?");

  const graph = buildArticleJsonLd({
    post: {
      title: "Sự việc nóng hôm nay",
      excerpt: "",
      contentHtml: `<p>Đoạn mở đầu mô tả rõ sự việc.</p>${faqHtml}`,
      coverImage: "https://cdn.example.com/pic.jpg",
      publishedAt: "2026-12-12T08:00:00+07:00",
      modifiedAt: "2026-12-12T09:00:00+07:00",
      videos: ["https://cdn.example.com/clip.mp4"],
    },
    settings: {
      siteTitle: "Nhiều Chuyện Đường Phố",
      siteDescription: "Tin nóng đường phố",
      logoUrl: "/assets/ncdp-street-icon.webp",
      fanpageUrl: "https://www.facebook.com/nhieuchuyenphoxa",
    },
    canonicalUrl: "https://news.example.com/2026/12/12/su-viec-nong/",
  });

  const types = graph["@graph"].map((node) => node["@type"]);
  assert.deepEqual(types, ["Organization", "WebSite", "NewsArticle", "BreadcrumbList", "FAQPage"]);
  const org = graph["@graph"][0];
  assert.deepEqual(org.sameAs, ["https://www.facebook.com/nhieuchuyenphoxa"]);
  const article = graph["@graph"][2];
  assert.equal(article.inLanguage, "vi-VN");
  assert.ok(article.wordCount > 10);
  assert.equal(article.video.length, 1);
  assert.equal(article.video[0].contentUrl, "https://cdn.example.com/clip.mp4");
  assert.match(deriveDescription({ contentHtml: `<p>${"a ".repeat(150)}</p>` }), /…$/);
});

test("article page renders SEO/AEO/GEO metadata, breadcrumb, data-nosnippet and related internal links", () => {
  const html = renderArticlePage({
    post: {
      id: "post-1",
      slug: "bai-chinh",
      title: "Bài viết chính",
      excerpt: "Tóm tắt ngắn gọn cho AI và Google",
      contentHtml: "<p>Nội dung chi tiết của bài viết chính.</p>",
      coverImage: "https://cdn.example.com/cover.jpg",
      coverAlt: "",
      publishedAt: "2026-12-12T08:00:00Z",
      modifiedAt: "2026-12-12T09:30:00Z",
    },
    settings: {
      siteTitle: "NCDP",
      siteDescription: "Mô tả",
      logoUrl: "/assets/ncdp-street-icon.webp",
      fanpageUrl: "https://www.facebook.com/demo",
    },
    canonicalUrl: "https://news.example.com/2026/12/12/bai-chinh/",
    relatedPosts: [
      { id: "post-1", slug: "bai-chinh", title: "Bài viết chính", permalink: "/2026/12/12/bai-chinh/" },
      { id: "post-2", slug: "bai-lien-quan", title: "Bài liên quan", permalink: "/2026/12/11/bai-lien-quan/", publishedAt: "2026-12-11T08:00:00Z", coverImage: "https://cdn.example.com/2.jpg" },
      { id: "post-3", slug: "bai-khong-anh", title: "Bài không ảnh", permalink: "/2026/12/10/bai-khong-anh/", publishedAt: "invalid" },
    ],
  });

  assert.match(html, /<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"/);
  assert.match(html, /<meta property="og:locale" content="vi_VN"/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image"/);
  assert.match(html, /<meta property="article:published_time" content="2026-12-12T08:00:00\.000Z"/);
  assert.match(html, /<link rel="alternate" type="application\/rss\+xml"/);
  assert.match(html, /<script type="application\/ld\+json">.*"@type":"NewsArticle"/);
  assert.match(html, /<nav class="breadcrumb" aria-label="Breadcrumb">/);
  assert.match(html, /class="article-cover"[^>]*alt="Bài viết chính"[^>]*fetchpriority="high"/);
  assert.match(html, /class="article-fanpage" data-nosnippet/);
  assert.match(html, /id="promo-overlay"[^>]*data-nosnippet/);
  assert.match(html, /class="related-posts"/);
  assert.match(html, /href="\/2026\/12\/11\/bai-lien-quan\/"/);
  assert.match(html, /href="\/2026\/12\/10\/bai-khong-anh\/"/);
  assert.equal((html.match(/href="\/2026\/12\/12\/bai-chinh\/"/g) || []).length, 0);
});

test("SSR homepage renders crawlable cards, pagination links, prev/next and CollectionPage JSON-LD", () => {
  const posts = [
    { id: "p1", title: "Tin 1", permalink: "/2026/12/12/tin-1/", excerpt: "Mô tả 1", publishedAt: "2026-12-12T10:00:00Z", coverImage: "https://cdn.example.com/1.jpg" },
    { id: "p2", title: "Tin 2", permalink: "/2026/12/11/tin-2/", excerpt: "", videos: ["https://cdn.example.com/v.mp4"], publishedAt: "invalid" },
  ];
  const page2 = renderHomePage({
    posts,
    total: 30,
    page: 2,
    totalPages: 3,
    settings: { siteTitle: "NCDP", siteDescription: "Tin phố xá", logoUrl: "/assets/ncdp-street-icon.webp" },
    origin: "https://news.example.com",
  });
  assert.match(page2, /<link rel="canonical" href="https:\/\/news\.example\.com\/\?page=2"/);
  assert.match(page2, /<link rel="prev" href="https:\/\/news\.example\.com\/"/);
  assert.match(page2, /<link rel="next" href="https:\/\/news\.example\.com\/\?page=3"/);
  assert.match(page2, /<a class="page-link" href="\/\?page=2" aria-current="page">2<\/a>/);
  assert.match(page2, /href="\/2026\/12\/12\/tin-1\/"/);
  assert.match(page2, /Bài viết có video/);
  assert.match(page2, /"@type":"CollectionPage"/);
  assert.match(page2, /"@type":"ItemList"/);
  assert.equal(buildHomeJsonLd({ posts, settings: { siteTitle: "NCDP", logoUrl: "/assets/ncdp-street-icon.webp" }, origin: "https://news.example.com", page: 1 })["@graph"][2].url, "https://news.example.com/");

  const empty = renderHomePage({
    posts: [],
    total: 0,
    page: 1,
    totalPages: 1,
    settings: { siteTitle: "NCDP", siteDescription: "", logoUrl: "/assets/ncdp-street-icon.webp" },
    origin: "https://news.example.com",
  });
  assert.match(empty, /Chưa có bài viết/);
  assert.doesNotMatch(empty, /rel="prev"|rel="next"/);
});

test("robots.txt, sitemap.xml, rss.xml and llms.txt generators output valid crawler formats", () => {
  const origin = "https://news.example.com";
  const settings = {
    siteTitle: "Nhiều Chuyện & Phố Xá",
    siteDescription: "Tin tức mỗi ngày",
    fanpageUrl: "https://www.facebook.com/nhieuchuyenphoxa",
  };
  const posts = [
    {
      title: "Bài <1> & [test]",
      permalink: "/2026/12/12/bai-1/",
      excerpt: "Tóm tắt bài 1",
      publishedAt: "2026-12-12T08:00:00Z",
      modifiedAt: "2026-12-12T09:00:00Z",
      coverImage: "https://cdn.example.com/1.jpg",
    },
  ];

  const robots = renderRobotsTxt(origin);
  assert.match(robots, /User-agent: OAI-SearchBot/);
  assert.match(robots, /User-agent: PerplexityBot/);
  assert.match(robots, /User-agent: Claude-SearchBot/);
  assert.match(robots, /Disallow: \/admin/);
  assert.match(robots, /Sitemap: https:\/\/news\.example\.com\/sitemap\.xml/);

  const sitemap = renderSitemapXml({ posts, origin });
  assert.match(sitemap, /<loc>https:\/\/news\.example\.com\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/news\.example\.com\/2026\/12\/12\/bai-1\/<\/loc>/);
  assert.match(sitemap, /<image:loc>https:\/\/cdn\.example\.com\/1\.jpg<\/image:loc>/);
  assert.match(sitemap, /Bài &lt;1&gt; &amp; \[test\]/);

  const rss = renderRssXml({ posts, settings, origin });
  assert.match(rss, /<rss version="2\.0"/);
  assert.match(rss, /<language>vi-VN<\/language>/);
  assert.match(rss, /<guid isPermaLink="true">https:\/\/news\.example\.com\/2026\/12\/12\/bai-1\/<\/guid>/);
  assert.match(rss, /<media:content url="https:\/\/cdn\.example\.com\/1\.jpg"/);

  const llms = renderLlmsTxt({ posts, settings, origin });
  assert.match(llms, /^# Nhiều Chuyện & Phố Xá/m);
  assert.match(llms, /Sitemap: https:\/\/news\.example\.com\/sitemap\.xml/);
  assert.match(llms, /Fanpage: https:\/\/www\.facebook\.com\/nhieuchuyenphoxa/);
  assert.match(llms, /- \[Bài <1> & test\]\(https:\/\/news\.example\.com\/2026\/12\/12\/bai-1\/\) \(2026-12-12\): Tóm tắt bài 1/);
  assert.match(renderLlmsTxt({ posts: [], settings: { siteTitle: "Demo" }, origin }), /chưa có bài viết/);
});

test("content-store feed helpers return only published posts and endpoints respond with proper headers", async () => {
  const client = createMemoryKv();
  await savePost({ id: "pub-1", slug: "pub-1", title: "Published 1", permalink: "/2026/12/12/pub-1/", status: "published", publishedAt: "2026-12-12T10:00:00Z" }, client);
  await savePost({ id: "draft-1", slug: "draft-1", title: "Draft 1", permalink: "/2026/12/12/draft-1/", status: "draft", publishedAt: "2026-12-12T11:00:00Z" }, client);
  const feed = await listPublishedFeed(50, client);
  assert.equal(feed.length, 1);
  assert.equal(feed[0].id, "pub-1");
  const recent = await getRecentPublishedPosts(5, client);
  assert.equal(recent.length, 1);

  clearRecentPostsCache();
  await saveSettings(DEFAULT_SETTINGS);
  await savePost({
    id: "seo-int-1",
    slug: "seo-int-1",
    title: "Bài kiểm tra SEO",
    excerpt: "Tóm tắt kiểm tra SEO",
    contentHtml: "<p>Nội dung đầy đủ bài kiểm tra SEO.</p>",
    permalink: "/2026/12/12/seo-int-1/",
    status: "published",
    publishedAt: "2026-12-12T10:00:00Z",
  });
  await savePost({
    id: "seo-int-2",
    slug: "seo-int-2",
    title: "Bài liên quan SEO",
    excerpt: "Tóm tắt bài liên quan",
    contentHtml: "<p>Nội dung bài liên quan.</p>",
    permalink: "/2026/12/11/seo-int-2/",
    status: "published",
    publishedAt: "2026-12-11T10:00:00Z",
  });

  try {
    const homeRes = mockRes();
    await homeHandler(mockReq("GET", { page: "1" }), homeRes);
    assert.equal(homeRes.statusCode, 200);
    assert.match(homeRes.headers["content-type"], /text\/html/);
    assert.match(homeRes.body, /Bài kiểm tra SEO/);

    const homeHead = mockRes();
    await homeHandler(mockReq("HEAD"), homeHead);
    assert.equal(homeHead.statusCode, 200);
    assert.equal(homeHead.body, "");

    const robotsRes = mockRes();
    await robotsHandler(mockReq("GET"), robotsRes);
    assert.equal(robotsRes.statusCode, 200);
    assert.match(robotsRes.headers["content-type"], /text\/plain/);
    assert.match(robotsRes.body, /Sitemap: https:\/\/example\.test\/sitemap\.xml/);

    const sitemapRes = mockRes();
    await sitemapHandler(mockReq("GET"), sitemapRes);
    assert.equal(sitemapRes.statusCode, 200);
    assert.match(sitemapRes.headers["content-type"], /application\/xml/);
    assert.match(sitemapRes.body, /seo-int-1/);

    const rssRes = mockRes();
    await rssHandler(mockReq("GET"), rssRes);
    assert.equal(rssRes.statusCode, 200);
    assert.match(rssRes.headers["content-type"], /application\/rss\+xml/);
    assert.match(rssRes.body, /Bài kiểm tra SEO/);

    const llmsRes = mockRes();
    await llmsHandler(mockReq("GET"), llmsRes);
    assert.equal(llmsRes.statusCode, 200);
    assert.match(llmsRes.headers["content-type"], /text\/plain/);
    assert.match(llmsRes.body, /Bài kiểm tra SEO/);

    const postRes = mockRes();
    await pageHandler(mockReq("GET", { slug: "seo-int-1" }), postRes);
    assert.equal(postRes.statusCode, 200);
    assert.match(postRes.body, /Bài liên quan SEO/);
    assert.match(postRes.body, /"@type":"NewsArticle"/);

    const notFound = mockRes();
    await pageHandler(mockReq("GET", { slug: "khong-ton-tai-seo" }), notFound);
    assert.equal(notFound.statusCode, 404);
    assert.match(notFound.body, /noindex, nofollow/);

    const methodNotAllowed = mockRes();
    await robotsHandler(mockReq("POST"), methodNotAllowed);
    assert.equal(methodNotAllowed.statusCode, 405);
  } finally {
    await deletePost("seo-int-1");
    await deletePost("seo-int-2");
  }
});

test("Vercel config routes root and crawler endpoints without a static CSR index.html shadowing SSR", () => {
  const root = path.join(__dirname, "..");
  assert.equal(fs.existsSync(path.join(root, "index.html")), false);
  const vercel = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
  const map = Object.fromEntries(vercel.rewrites.map((rule) => [rule.source, rule.destination]));
  assert.equal(map["/"], "/api/content/home");
  assert.equal(map["/robots.txt"], "/api/content/robots");
  assert.equal(map["/sitemap.xml"], "/api/content/sitemap");
  assert.equal(map["/rss.xml"], "/api/content/rss");
  assert.equal(map["/llms.txt"], "/api/content/llms");
});
