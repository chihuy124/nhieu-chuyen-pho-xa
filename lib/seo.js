const { textFromHtml } = require("./content");
const { escapeAttribute, isAllowedFacebookUrl } = require("./security");

const ROBOTS_INDEX_DIRECTIVE = "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1";

function escapeXml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function serializeJsonLd(data) {
  return JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function renderJsonLdScript(data) {
  return `<script type="application/ld+json">${serializeJsonLd(data)}</script>`;
}

function toIsoDate(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
}

function plainTextFromPost(post) {
  return textFromHtml(post?.contentHtml || "").replace(/\s+/g, " ").trim();
}

function deriveDescription(post, fallback = "") {
  const explicit = String(post?.excerpt || "").replace(/\s+/g, " ").trim();
  if (explicit) return explicit.slice(0, 300);
  const body = plainTextFromPost(post);
  if (body) return body.length > 200 ? `${body.slice(0, 199).trim()}…` : body;
  return String(fallback || "").replace(/\s+/g, " ").trim().slice(0, 300);
}

function countWords(text) {
  const clean = String(text || "").trim();
  return clean ? clean.split(/\s+/).length : 0;
}

function extractFaqPairs(html) {
  const pairs = [];
  const pattern = /<h[23][^>]*>([\s\S]*?)<\/h[23]>\s*<p[^>]*>([\s\S]*?)<\/p>/gi;
  let match;
  while ((match = pattern.exec(String(html || ""))) && pairs.length < 10) {
    const question = textFromHtml(match[1]).replace(/\s+/g, " ").trim();
    const answer = textFromHtml(match[2]).replace(/\s+/g, " ").trim();
    if (question.length >= 8 && question.endsWith("?") && answer.length >= 20) {
      pairs.push({ question, answer });
    }
  }
  return pairs;
}

function buildOrganizationSchema(settings, origin) {
  const logoUrl = new URL(settings.logoUrl || "/assets/ncdp-street-icon.webp", origin).toString();
  const org = {
    "@type": "Organization",
    "@id": `${origin}/#organization`,
    name: settings.siteTitle,
    url: `${origin}/`,
    logo: {
      "@type": "ImageObject",
      url: logoUrl,
    },
  };
  if (isAllowedFacebookUrl(settings.fanpageUrl)) {
    org.sameAs = [settings.fanpageUrl];
  }
  return org;
}

function buildWebsiteSchema(settings, origin) {
  return {
    "@type": "WebSite",
    "@id": `${origin}/#website`,
    url: `${origin}/`,
    name: settings.siteTitle,
    description: settings.siteDescription || "",
    inLanguage: "vi-VN",
    publisher: { "@id": `${origin}/#organization` },
  };
}

function buildArticleJsonLd({ post, settings, canonicalUrl }) {
  const origin = new URL(canonicalUrl).origin;
  const image = new URL(post.coverImage || settings.logoUrl, origin).toString();
  const bodyText = plainTextFromPost(post);
  const description = deriveDescription(post, settings.siteDescription);
  const datePublished = toIsoDate(post.publishedAt);
  const dateModified = toIsoDate(post.modifiedAt || post.updatedAt || post.publishedAt);
  const wordCount = countWords(bodyText);

  const article = {
    "@type": "NewsArticle",
    "@id": `${canonicalUrl}#article`,
    mainEntityOfPage: { "@type": "WebPage", "@id": canonicalUrl },
    url: canonicalUrl,
    headline: String(post.title || settings.siteTitle).slice(0, 110),
    description,
    image: [image],
    inLanguage: "vi-VN",
    author: { "@id": `${origin}/#organization` },
    publisher: { "@id": `${origin}/#organization` },
    isPartOf: { "@id": `${origin}/#website` },
  };
  if (datePublished) article.datePublished = datePublished;
  if (dateModified) article.dateModified = dateModified;
  if (wordCount > 0) article.wordCount = wordCount;
  if (bodyText) article.articleBody = bodyText.slice(0, 1500);
  if (Array.isArray(post.videos) && post.videos.length > 0) {
    article.video = post.videos.slice(0, 5).map((contentUrl) => ({
      "@type": "VideoObject",
      name: post.title || settings.siteTitle,
      description: description || post.title || settings.siteTitle,
      thumbnailUrl: [image],
      contentUrl,
      ...(datePublished ? { uploadDate: datePublished } : {}),
    }));
  }

  const graph = [
    buildOrganizationSchema(settings, origin),
    buildWebsiteSchema(settings, origin),
    article,
    {
      "@type": "BreadcrumbList",
      "@id": `${canonicalUrl}#breadcrumb`,
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Trang chủ", item: `${origin}/` },
        { "@type": "ListItem", position: 2, name: post.title || settings.siteTitle, item: canonicalUrl },
      ],
    },
  ];

  const faqPairs = extractFaqPairs(post.contentHtml);
  if (faqPairs.length > 0) {
    graph.push({
      "@type": "FAQPage",
      "@id": `${canonicalUrl}#faq`,
      mainEntity: faqPairs.map(({ question, answer }) => ({
        "@type": "Question",
        name: question,
        acceptedAnswer: { "@type": "Answer", text: answer },
      })),
    });
  }

  return { "@context": "https://schema.org", "@graph": graph };
}

function buildHomeJsonLd({ posts = [], settings, origin, page = 1 }) {
  const pageUrl = page > 1 ? `${origin}/?page=${page}` : `${origin}/`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      buildOrganizationSchema(settings, origin),
      buildWebsiteSchema(settings, origin),
      {
        "@type": "CollectionPage",
        "@id": `${pageUrl}#webpage`,
        url: pageUrl,
        name: page > 1 ? `${settings.siteTitle} – Trang ${page}` : settings.siteTitle,
        description: settings.siteDescription || "",
        inLanguage: "vi-VN",
        isPartOf: { "@id": `${origin}/#website` },
        mainEntity: {
          "@type": "ItemList",
          itemListElement: posts.map((post, index) => ({
            "@type": "ListItem",
            position: index + 1,
            url: new URL(post.permalink, origin).toString(),
            name: post.title,
          })),
        },
      },
    ],
  };
}

function renderRobotsTxt(origin) {
  const disallowed = [
    "Disallow: /admin",
    "Disallow: /api/",
    "Disallow: /l-j.co/",
    "Disallow: /post.html",
    "Disallow: /r/",
  ].join("\n");

  const aiCrawlers = [
    "OAI-SearchBot",
    "ChatGPT-User",
    "GPTBot",
    "PerplexityBot",
    "Claude-SearchBot",
    "ClaudeBot",
    "Google-Extended",
    "Applebot-Extended",
  ];

  const sections = [
    `User-agent: *\nAllow: /\n${disallowed}`,
    ...aiCrawlers.map((bot) => `User-agent: ${bot}\nAllow: /\n${disallowed}`),
    `Sitemap: ${origin}/sitemap.xml`,
  ];
  return `${sections.join("\n\n")}\n`;
}

function renderSitemapXml({ posts = [], origin }) {
  const latestDate = toIsoDate(posts[0]?.modifiedAt || posts[0]?.updatedAt || posts[0]?.publishedAt);
  const homeEntry = [
    "  <url>",
    `    <loc>${escapeXml(`${origin}/`)}</loc>`,
    ...(latestDate ? [`    <lastmod>${escapeXml(latestDate)}</lastmod>`] : []),
    "    <changefreq>hourly</changefreq>",
    "    <priority>1.0</priority>",
    "  </url>",
  ].join("\n");

  const postEntries = posts.map((post) => {
    const loc = new URL(post.permalink, origin).toString();
    const lastmod = toIsoDate(post.modifiedAt || post.updatedAt || post.publishedAt);
    const imageUrl = post.coverImage ? new URL(post.coverImage, origin).toString() : "";
    const lines = [
      "  <url>",
      `    <loc>${escapeXml(loc)}</loc>`,
      ...(lastmod ? [`    <lastmod>${escapeXml(lastmod)}</lastmod>`] : []),
      "    <changefreq>weekly</changefreq>",
      "    <priority>0.8</priority>",
    ];
    if (imageUrl) {
      lines.push(
        "    <image:image>",
        `      <image:loc>${escapeXml(imageUrl)}</image:loc>`,
        ...(post.title ? [`      <image:title>${escapeXml(post.title)}</image:title>`] : []),
        "    </image:image>",
      );
    }
    lines.push("  </url>");
    return lines.join("\n");
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
    homeEntry,
    ...postEntries,
    "</urlset>",
  ].join("\n");
}

function renderRssXml({ posts = [], settings, origin }) {
  const feedUrl = `${origin}/rss.xml`;
  const lastBuild = posts[0]?.publishedAt ? new Date(posts[0].publishedAt) : new Date();
  const buildDate = Number.isNaN(lastBuild.getTime()) ? new Date().toUTCString() : lastBuild.toUTCString();
  const items = posts.map((post) => {
    const link = new URL(post.permalink, origin).toString();
    const description = deriveDescription(post, settings.siteDescription);
    const parsedDate = new Date(post.publishedAt);
    const pubDate = Number.isNaN(parsedDate.getTime()) ? "" : parsedDate.toUTCString();
    const lines = [
      "    <item>",
      `      <title>${escapeXml(post.title)}</title>`,
      `      <link>${escapeXml(link)}</link>`,
      `      <guid isPermaLink="true">${escapeXml(link)}</guid>`,
      `      <description>${escapeXml(description)}</description>`,
      ...(pubDate ? [`      <pubDate>${escapeXml(pubDate)}</pubDate>`] : []),
    ];
    if (post.coverImage) {
      lines.push(`      <media:content url="${escapeXml(new URL(post.coverImage, origin).toString())}" medium="image" />`);
    }
    lines.push("    </item>");
    return lines.join("\n");
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">',
    "  <channel>",
    `    <title>${escapeXml(settings.siteTitle)}</title>`,
    `    <link>${escapeXml(`${origin}/`)}</link>`,
    `    <description>${escapeXml(settings.siteDescription || settings.siteTitle)}</description>`,
    "    <language>vi-VN</language>",
    `    <lastBuildDate>${escapeXml(buildDate)}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />`,
    ...items,
    "  </channel>",
    "</rss>",
  ].join("\n");
}

function renderLlmsTxt({ posts = [], settings, origin }) {
  const lines = [
    `# ${settings.siteTitle}`,
    "",
    `> ${settings.siteDescription || settings.siteTitle}`,
    "",
    `- Trang chủ: ${origin}/`,
    "- Ngôn ngữ: Tiếng Việt (vi-VN)",
    `- Sitemap: ${origin}/sitemap.xml`,
    `- RSS Feed: ${origin}/rss.xml`,
  ];
  if (isAllowedFacebookUrl(settings.fanpageUrl)) {
    lines.push(`- Fanpage: ${settings.fanpageUrl}`);
  }
  lines.push("", "## Bài viết mới nhất", "");
  if (posts.length === 0) {
    lines.push("- Hiện chưa có bài viết nào được xuất bản.");
  } else {
    for (const post of posts) {
      const url = new URL(post.permalink, origin).toString();
      const date = String(post.publishedAt || "").slice(0, 10);
      const dateLabel = /^\d{4}-\d{2}-\d{2}$/.test(date) ? ` (${date})` : "";
      const summary = deriveDescription(post, "").replace(/\s+/g, " ").trim();
      const safeTitle = String(post.title || "Bài viết").replace(/[\[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim();
      lines.push(`- [${safeTitle}](${url})${dateLabel}${summary ? `: ${summary}` : ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function renderOpenGraphArticleMeta({ post, settings, canonicalUrl }) {
  const description = deriveDescription(post, settings.siteDescription);
  const image = new URL(post.coverImage || settings.logoUrl, canonicalUrl).toString();
  const published = toIsoDate(post.publishedAt);
  const modified = toIsoDate(post.modifiedAt || post.updatedAt || post.publishedAt);
  return [
    `<meta name="description" content="${escapeAttribute(description)}" />`,
    `<meta name="robots" content="${ROBOTS_INDEX_DIRECTIVE}" />`,
    '<meta property="og:type" content="article" />',
    '<meta property="og:locale" content="vi_VN" />',
    `<meta property="og:site_name" content="${escapeAttribute(settings.siteTitle)}" />`,
    `<meta property="og:title" content="${escapeAttribute(post.title)}" />`,
    `<meta property="og:description" content="${escapeAttribute(description)}" />`,
    `<meta property="og:image" content="${escapeAttribute(image)}" />`,
    `<meta property="og:url" content="${escapeAttribute(canonicalUrl)}" />`,
    ...(published ? [`<meta property="article:published_time" content="${escapeAttribute(published)}" />`] : []),
    ...(modified ? [`<meta property="article:modified_time" content="${escapeAttribute(modified)}" />`] : []),
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${escapeAttribute(post.title)}" />`,
    `<meta name="twitter:description" content="${escapeAttribute(description)}" />`,
    `<meta name="twitter:image" content="${escapeAttribute(image)}" />`,
  ].join("\n  ");
}

module.exports = {
  ROBOTS_INDEX_DIRECTIVE,
  buildArticleJsonLd,
  buildHomeJsonLd,
  buildOrganizationSchema,
  buildWebsiteSchema,
  countWords,
  deriveDescription,
  escapeXml,
  extractFaqPairs,
  renderJsonLdScript,
  renderLlmsTxt,
  renderOpenGraphArticleMeta,
  renderRobotsTxt,
  renderRssXml,
  renderSitemapXml,
  serializeJsonLd,
  toIsoDate,
};
