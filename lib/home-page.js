const { formatDate } = (() => {
  function fmt(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? ""
      : new Intl.DateTimeFormat("vi-VN", { dateStyle: "long", timeZone: "Asia/Ho_Chi_Minh" }).format(date);
  }
  return { formatDate: fmt };
})();
const {
  ROBOTS_INDEX_DIRECTIVE,
  buildHomeJsonLd,
  deriveDescription,
  renderJsonLdScript,
} = require("./seo");
const { escapeAttribute } = require("./security");

function renderPostCard(post, index) {
  const image = post.coverImage
    ? `<img src="${escapeAttribute(post.coverImage)}" alt="${escapeAttribute(post.coverAlt || post.title)}"${index < 3 ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async" />`
    : "";
  const summary = deriveDescription(post, post.videos?.length ? "Bài viết có video" : "Đọc nội dung bài viết");
  const dateLabel = formatDate(post.publishedAt);
  return `<article class="post-card">
        <a class="post-card-image" href="${escapeAttribute(post.permalink)}" aria-label="${escapeAttribute(post.title)}">${image}</a>
        <div>
          ${dateLabel ? `<time datetime="${escapeAttribute(post.publishedAt)}">${escapeAttribute(dateLabel)}</time>` : ""}
          <a href="${escapeAttribute(post.permalink)}"><h3>${escapeAttribute(post.title)}</h3></a>
          <p>${escapeAttribute(summary)}</p>
        </div>
      </article>`;
}

function renderPagination({ page, totalPages }) {
  if (totalPages <= 1) return "";
  const first = Math.max(1, page - 2);
  const last = Math.min(totalPages, page + 2);
  const links = [];
  for (let current = first; current <= last; current += 1) {
    const href = current === 1 ? "/" : `/?page=${current}`;
    const currentAttr = current === page ? ' aria-current="page"' : "";
    links.push(`<a class="page-link" href="${href}"${currentAttr}>${current}</a>`);
  }
  return `<nav id="pagination" class="pagination" aria-label="Phân trang">${links.join("")}</nav>`;
}

function renderHomePage({ posts = [], total = 0, page = 1, totalPages = 1, settings, origin }) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeTotalPages = Math.max(1, Number(totalPages) || 1);
  const canonicalUrl = safePage > 1 ? `${origin}/?page=${safePage}` : `${origin}/`;
  const title = safePage > 1 ? `${settings.siteTitle} – Trang ${safePage}` : settings.siteTitle;
  const description = settings.siteDescription || settings.siteTitle;
  const image = new URL(settings.logoUrl || "/assets/ncdp-street-icon.webp", origin).toString();
  const prevUrl = safePage > 1 ? (safePage === 2 ? `${origin}/` : `${origin}/?page=${safePage - 1}`) : "";
  const nextUrl = safePage < safeTotalPages ? `${origin}/?page=${safePage + 1}` : "";
  const cards = posts.map(renderPostCard).join("\n      ");
  const pagination = renderPagination({ page: safePage, totalPages: safeTotalPages });
  const structuredData = renderJsonLdScript(buildHomeJsonLd({ posts, settings, origin, page: safePage }));

  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <title>${escapeAttribute(title)}</title>
  <meta name="description" content="${escapeAttribute(description)}" />
  <meta name="robots" content="${ROBOTS_INDEX_DIRECTIVE}" />
  <meta property="og:type" content="website" />
  <meta property="og:locale" content="vi_VN" />
  <meta property="og:site_name" content="${escapeAttribute(settings.siteTitle)}" />
  <meta property="og:title" content="${escapeAttribute(title)}" />
  <meta property="og:description" content="${escapeAttribute(description)}" />
  <meta property="og:image" content="${escapeAttribute(image)}" />
  <meta property="og:url" content="${escapeAttribute(canonicalUrl)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeAttribute(title)}" />
  <meta name="twitter:description" content="${escapeAttribute(description)}" />
  <meta name="twitter:image" content="${escapeAttribute(image)}" />
  <link rel="canonical" href="${escapeAttribute(canonicalUrl)}" />
  ${prevUrl ? `<link rel="prev" href="${escapeAttribute(prevUrl)}" />` : ""}
  ${nextUrl ? `<link rel="next" href="${escapeAttribute(nextUrl)}" />` : ""}
  <link rel="alternate" type="application/rss+xml" title="${escapeAttribute(settings.siteTitle)} RSS" href="/rss.xml" />
  <link rel="icon" href="/assets/ncdp-street-icon.webp" type="image/webp" />
  <link rel="apple-touch-icon" href="/assets/ncdp-street-icon.png" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;500;600;700&amp;display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/assets/site.css?v=4" />
  ${structuredData}
</head>
<body>
  <a class="skip-link" href="#content">Chuyển đến phần nội dung</a>
  <header class="site-header">
    <a class="site-name" href="/" data-site-title>${escapeAttribute(settings.siteTitle)}</a>
  </header>

  <main id="content" class="home-shell">
    <section class="brand-intro">
      <img class="brand-logo" data-site-logo src="${escapeAttribute(settings.logoUrl)}" alt="${escapeAttribute(settings.siteTitle)}" />
      <div>
        <p class="eyebrow">Tin mới mỗi ngày</p>
        <h1>Những câu chuyện đang được quan tâm</h1>
        <p data-site-description>${escapeAttribute(description)}</p>
      </div>
    </section>

    <section aria-labelledby="latest-title">
      <div class="section-heading">
        <h2 id="latest-title">Bài viết mới</h2>
        <span id="post-count" class="post-count">${escapeAttribute(`${total} bài viết`)}</span>
      </div>
      ${posts.length > 0
        ? `<div id="post-list" class="post-grid">${cards}</div>`
        : `<div id="empty-state" class="empty-state"><h2>Chưa có bài viết</h2><p>Nội dung mới sẽ sớm được cập nhật.</p></div>`}
      ${pagination}
    </section>
  </main>

  <footer class="site-footer"><span data-site-title>${escapeAttribute(settings.siteTitle)}</span> · Nội dung cập nhật mỗi ngày</footer>
</body>
</html>`;
}

module.exports = { renderHomePage, renderPagination, renderPostCard };
