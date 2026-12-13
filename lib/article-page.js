const {
  buildArticleJsonLd,
  renderJsonLdScript,
  renderOpenGraphArticleMeta,
} = require("./seo");
const { escapeAttribute, isAllowedFacebookUrl } = require("./security");

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat("vi-VN", { dateStyle: "long", timeZone: "Asia/Ho_Chi_Minh" }).format(date);
}

function prioritizeFirstVideo(html) {
  return String(html || "").replace(/<video\b([^>]*)>/i, (_tag, attributes) => {
    const withoutPreload = attributes.replace(/\s+preload=(?:"[^"]*"|'[^']*'|[^\s>]+)/i, "");
    return `<video${withoutPreload} preload="auto">`;
  });
}

function renderFanpageCallToAction(settings) {
  if (!isAllowedFacebookUrl(settings.fanpageUrl)) return "";
  return `<p class="article-fanpage" data-nosnippet>FANPAGE: <a href="${escapeAttribute(settings.fanpageUrl)}" target="_blank" rel="noopener noreferrer">THEO DÕI TẠI ĐÂY</a></p>`;
}

function renderRelatedPosts(relatedPosts = [], currentPost = {}) {
  const items = relatedPosts
    .filter((item) => item && item.permalink && item.id !== currentPost.id && item.slug !== currentPost.slug)
    .slice(0, 4);
  if (!items.length) return "";
  const cards = items.map((item) => {
    const dateLabel = formatDate(item.publishedAt);
    const thumb = item.coverImage
      ? `<img src="${escapeAttribute(item.coverImage)}" alt="${escapeAttribute(item.coverAlt || item.title)}" loading="lazy" decoding="async" />`
      : "";
    return `<li><a class="related-card" href="${escapeAttribute(item.permalink)}">${thumb ? `<span class="related-thumb">${thumb}</span>` : ""}<span class="related-body">${dateLabel ? `<time datetime="${escapeAttribute(item.publishedAt)}">${escapeAttribute(dateLabel)}</time>` : ""}<strong>${escapeAttribute(item.title)}</strong></span></a></li>`;
  }).join("");
  return `<section class="related-posts" aria-labelledby="related-title"><h2 id="related-title">Bài viết mới khác</h2><ul class="related-list">${cards}</ul></section>`;
}

function renderArticlePage({ post, settings, canonicalUrl, preconnectOrigins = [], relatedPosts = [] }) {
  const contentHtml = prioritizeFirstVideo(post.contentHtml);
  const hasEmbeddedVideo = /<video\b/i.test(contentHtml);
  const videos = (post.videos || [])
    .filter((url) => !contentHtml.includes(url))
    .map((url, index) => `<video class="article-video" src="${escapeAttribute(url)}" controls playsinline preload="${!hasEmbeddedVideo && index === 0 ? "auto" : "metadata"}"></video>`)
    .join("");
  const cover = post.coverImage
    ? `<img class="article-cover" src="${escapeAttribute(post.coverImage)}" alt="${escapeAttribute(post.coverAlt || post.title)}" fetchpriority="high" decoding="async" />`
    : "";
  const excerpt = post.excerpt ? `<p class="article-excerpt">${escapeAttribute(post.excerpt)}</p>` : "";
  const fanpageCallToAction = renderFanpageCallToAction(settings);
  const relatedSection = renderRelatedPosts(relatedPosts, post);
  const metaTags = renderOpenGraphArticleMeta({ post, settings, canonicalUrl });
  const structuredData = renderJsonLdScript(buildArticleJsonLd({ post, settings, canonicalUrl }));
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <title>${escapeAttribute(post.title)} – ${escapeAttribute(settings.siteTitle)}</title>
  ${metaTags}
  <link rel="canonical" href="${escapeAttribute(canonicalUrl)}" />
  <link rel="alternate" type="application/rss+xml" title="${escapeAttribute(settings.siteTitle)} RSS" href="/rss.xml" />
  <link rel="icon" href="/assets/ncdp-street-icon.webp" type="image/webp" />
  <link rel="apple-touch-icon" href="/assets/ncdp-street-icon.png" />
  ${preconnectOrigins.map((origin) => `<link rel="dns-prefetch" href="${escapeAttribute(origin)}" />\n  <link rel="preconnect" href="${escapeAttribute(origin)}" />`).join("\n  ")}
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;500;600;700&amp;display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/assets/site.css?v=4" />
  ${structuredData}
</head>
<body>
  <a class="skip-link" href="#content">Chuyển đến phần nội dung</a>
  <header class="site-header">
    <a class="site-name article-site-name" href="/">
      <img class="site-name-logo" data-site-logo src="${escapeAttribute(settings.logoUrl)}" alt="" />
      <span data-site-title>${escapeAttribute(settings.siteTitle)}</span>
    </a>
  </header>
  <main id="content" class="article-shell">
    <nav class="breadcrumb" aria-label="Breadcrumb"><a href="/">Trang chủ</a><span aria-hidden="true">/</span><span aria-current="page">${escapeAttribute(post.title)}</span></nav>
    <article id="article" aria-live="polite">
      <header class="article-header"><h1>${escapeAttribute(post.title)}</h1><div class="article-meta"><time datetime="${escapeAttribute(post.publishedAt)}">${escapeAttribute(formatDate(post.publishedAt))}</time></div></header>
      ${excerpt}${cover}
      <div class="article-content">${contentHtml}</div>
      ${videos}
      ${fanpageCallToAction}
    </article>
    ${relatedSection}
    <div id="article-error" class="empty-state" hidden></div>
  </main>
  <footer class="site-footer"><span data-site-title>${escapeAttribute(settings.siteTitle)}</span> · Nội dung cập nhật mỗi ngày</footer>
  <div id="promo-overlay" class="promo-overlay" role="dialog" aria-modal="true" aria-label="Khuyến mãi" data-nosnippet hidden>
    <div class="promo-card"><img id="promo-image" alt="Khuyến mãi đặc biệt" /><button id="promo-close" class="promo-close" type="button" aria-label="Mở ưu đãi và đóng quảng cáo">×</button></div>
  </div>
  <script src="/assets/shared.js" defer></script>
  <script src="/assets/post.js?v=13" defer></script>
</body>
</html>`;
}

module.exports = { prioritizeFirstVideo, renderArticlePage, renderFanpageCallToAction, renderRelatedPosts };
