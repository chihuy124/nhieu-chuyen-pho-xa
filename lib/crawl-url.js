const crypto = require("node:crypto");
const { parseDocument, DomUtils } = require("htmlparser2");
const {
  buildPostPermalink,
  extractVideoUrls,
  getWordPressRedirectTarget,
  normalizeWordPressPost,
  sanitizeArticleHtml,
  textFromHtml,
} = require("./content");
const { SOURCE_ORIGINS } = require("./crawl");
const { assertPublicHttpUrl, createSafeFetcher } = require("./safe-fetch");
const { sanitizeExternalImageUrl } = require("./security");

const TRACKING_PARAMS = /^(?:utm_[a-z_]+|fbclid|gclid|gbraid|wbraid|mc_cid|mc_eid|zarsrc|_gl)$/i;
const CONTENT_CLASS_HINTS = [
  "entry-content", "post-content", "article-content", "article-body", "article__body",
  "td-post-content", "single-content", "content-detail", "detail-content", "fck_detail",
  "singular-content", "news-content", "post-body", "story-body", "the-content", "cms-body",
  "detail__content", "article__content", "content-article", "maincontent",
];
const ALWAYS_REMOVED_TAGS = new Set([
  "script", "style", "noscript", "template", "iframe", "form", "button", "input", "select",
  "textarea", "svg", "nav", "aside", "footer", "dialog",
]);
const NOISE_CLASS = /(^|[-_])(share|sharing|social|related|comments?|breadcrumbs?|sidebar|widget|newsletter|popup|advert(isement)?|ads?|sponsor(ed)?|tags?)([-_]|$)/i;
const ARTICLE_TYPES = new Set(["article", "newsarticle", "blogposting", "reportagenewsarticle", "webpage"]);
const MIN_CONTENT_TEXT = 120;

function canonicalArticleUrl(value) {
  const url = new URL(value);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
  }
  return url.toString();
}

function shortHash(value, length = 16) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, length);
}

function slugify(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120)
    .replace(/-+$/g, "");
}

function slugFromUrl(url, title) {
  const segments = new URL(url).pathname.split("/").filter(Boolean);
  let last = segments.at(-1) || "";
  try { last = decodeURIComponent(last); } catch (_error) { /* giữ nguyên chuỗi gốc */ }
  const fromPath = slugify(last.replace(/\.(?:html?|php|aspx?)$/i, ""));
  if (fromPath.length >= 3 && !/^\d+$/.test(fromPath)) return fromPath;
  const fromTitle = slugify(title);
  if (fromTitle.length >= 3) return fromTitle;
  return `bai-viet-${shortHash(url, 8)}`;
}

function attr(element, name) {
  return DomUtils.getAttributeValue(element, name) || "";
}

function classTokens(element) {
  return attr(element, "class").split(/\s+/).filter(Boolean);
}

function textLength(node) {
  return DomUtils.textContent(node).replace(/\s+/g, " ").trim().length;
}

function readMeta(document) {
  const meta = {};
  for (const element of DomUtils.getElementsByTagName("meta", document, true)) {
    const key = (attr(element, "property") || attr(element, "name") || attr(element, "itemprop")).toLowerCase();
    const content = attr(element, "content").trim();
    if (key && content && !meta[key]) meta[key] = content;
  }
  return meta;
}

function flattenJsonLd(value, output = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => flattenJsonLd(item, output));
  } else if (value && typeof value === "object") {
    output.push(value);
    if (value["@graph"]) flattenJsonLd(value["@graph"], output);
  }
  return output;
}

function readJsonLdArticle(document) {
  const scripts = DomUtils.findAll(
    (element) => element.name === "script" && attr(element, "type").toLowerCase() === "application/ld+json",
    document.children,
  );
  const nodes = [];
  for (const script of scripts) {
    try { flattenJsonLd(JSON.parse(DomUtils.textContent(script)), nodes); } catch (_error) { /* bỏ qua JSON-LD hỏng */ }
  }
  const typeOf = (node) => [].concat(node["@type"] || []).map((type) => String(type).toLowerCase());
  const candidates = nodes.filter((node) => typeOf(node).some((type) => ARTICLE_TYPES.has(type)));
  return candidates.find((node) => !typeOf(node).includes("webpage")) || candidates[0] || {};
}

function jsonLdImage(value) {
  const first = Array.isArray(value) ? value[0] : value;
  if (!first) return "";
  return typeof first === "string" ? first : String(first.url || first.contentUrl || "");
}

function absoluteUrl(value, baseUrl) {
  const raw = String(value || "").trim();
  if (!raw || raw.startsWith("data:") || raw.startsWith("javascript:")) return "";
  try { return sanitizeExternalImageUrl(new URL(raw, baseUrl).toString()); } catch (_error) { return ""; }
}

function absoluteSrcset(value, baseUrl) {
  return String(value || "")
    .split(",")
    .map((candidate) => {
      const [src, descriptor] = candidate.trim().split(/\s+/, 2);
      const url = absoluteUrl(src, baseUrl);
      return url ? [url, descriptor].filter(Boolean).join(" ") : "";
    })
    .filter(Boolean)
    .join(", ");
}

function removeAlwaysNoisyTags(document) {
  const nodes = DomUtils.findAll((element) => ALWAYS_REMOVED_TAGS.has(element.name), document.children);
  nodes.forEach((node) => DomUtils.removeElement(node));
}

function findContentRoot(document) {
  const itemprop = DomUtils.findAll((element) => attr(element, "itemprop").toLowerCase() === "articlebody", document.children);
  const byHint = CONTENT_CLASS_HINTS.flatMap((hint) => DomUtils.findAll(
    (element) => classTokens(element).includes(hint),
    document.children,
  ));
  const articles = DomUtils.getElementsByTagName("article", document, true);
  const mains = DomUtils.getElementsByTagName("main", document, true);
  for (const group of [itemprop, byHint, articles, mains]) {
    const best = group
      .map((element) => ({ element, length: textLength(element) }))
      .filter(({ length }) => length >= MIN_CONTENT_TEXT)
      .sort((left, right) => right.length - left.length)[0];
    if (best) return best.element;
  }
  for (const group of [itemprop, byHint, articles, mains]) {
    const withVideo = group.find((element) => DomUtils.getElementsByTagName("video", element, true, 1).length > 0);
    if (withVideo) return withVideo;
  }
  // Không có dấu hiệu quen thuộc: chọn khối chứa nhiều chữ trong các thẻ <p> con trực tiếp nhất.
  let best = null;
  let bestScore = 0;
  for (const element of DomUtils.findAll(() => true, document.children)) {
    const score = element.children
      .filter((child) => child.type === "tag" && child.name === "p")
      .reduce((sum, child) => sum + textLength(child), 0);
    if (score > bestScore) {
      best = element;
      bestScore = score;
    }
  }
  return bestScore >= MIN_CONTENT_TEXT ? best : null;
}

function cleanContentRoot(root, { baseUrl, title }) {
  const rootLength = Math.max(1, textLength(root));
  const noisy = DomUtils.findAll((element) => (
    element !== root
    && classTokens(element).some((token) => NOISE_CLASS.test(token))
    && textLength(element) < rootLength * 0.5
  ), root.children);
  noisy.forEach((node) => DomUtils.removeElement(node));
  const headings = DomUtils.getElementsByTagName("h1", root, true);
  headings
    .filter((heading) => DomUtils.textContent(heading).replace(/\s+/g, " ").trim() === title)
    .forEach((heading) => DomUtils.removeElement(heading));
  for (const element of DomUtils.findAll(() => true, root.children)) {
    const attribs = element.attribs || {};
    if (element.name === "img") {
      const lazy = attribs["data-src"] || attribs["data-lazy-src"] || attribs["data-original"] || attribs["data-url"];
      if (lazy && (!attribs.src || attribs.src.startsWith("data:"))) attribs.src = lazy;
      if (attribs["data-srcset"] && !attribs.srcset) attribs.srcset = attribs["data-srcset"];
      attribs.src = absoluteUrl(attribs.src, baseUrl);
      if (attribs.srcset) attribs.srcset = absoluteSrcset(attribs.srcset, baseUrl);
      if (!attribs.src) DomUtils.removeElement(element);
    } else if (element.name === "a" && attribs.href) {
      attribs.href = absoluteUrl(attribs.href, baseUrl);
    } else if (["video", "source"].includes(element.name)) {
      if (attribs.src) attribs.src = absoluteUrl(attribs.src, baseUrl);
      if (attribs.poster) attribs.poster = absoluteUrl(attribs.poster, baseUrl);
    }
  }
  return root;
}

function firstImage(root) {
  const image = DomUtils.findOne((element) => element.name === "img" && Boolean(attr(element, "src")), root.children);
  return image ? attr(image, "src") : "";
}

function paragraphsFromText(value) {
  return String(value || "")
    .split(/\n{2,}|\r\n\r\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => `<p>${part.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</p>`)
    .join("");
}

function normalizePublishedAt(...candidates) {
  for (const candidate of candidates) {
    const value = String(candidate || "").trim();
    if (value && Number.isFinite(Date.parse(value))) return value;
  }
  return new Date().toISOString();
}

function findWordPressJsonUrl(document, pageUrl, linkHeader = "") {
  const origin = new URL(pageUrl).origin;
  const resolveValidWpUrl = (href) => {
    let url;
    try { url = new URL(href, pageUrl); } catch (_error) { return ""; }
    const route = url.searchParams.get("rest_route") || url.pathname;
    if (url.origin !== origin || !/\/wp\/v2\/(?:posts|pages)\/\d+\/?$/.test(route)) return "";
    url.searchParams.set("_embed", "1");
    return url.toString();
  };
  const links = DomUtils.findAll((element) => (
    element.name === "link"
    && attr(element, "rel").toLowerCase().split(/\s+/).includes("alternate")
    && attr(element, "type").toLowerCase() === "application/json"
  ), document.children);
  for (const link of links) {
    const found = resolveValidWpUrl(attr(link, "href"));
    if (found) return found;
  }
  for (const part of String(linkHeader || "").split(",")) {
    const href = /^<([^>]+)>/.exec(part.trim())?.[1];
    if (href && /rel=["']?alternate\b/i.test(part) && /type=["']?application\/json\b/i.test(part)) {
      const found = resolveValidWpUrl(href);
      if (found) return found;
    }
  }
  return "";
}

function extractRedirectUrl(html, baseUrl) {
  const raw = String(html || "");
  const candidates = [];
  if (/<script\b/i.test(raw)) {
    const redirectVar = /\b(?:const|let|var)\s+redirectURL\s*=\s*(["'])(https?:\/\/[^"'<>\s]+)\1\s*;?/i.exec(raw);
    if (redirectVar) candidates.push(redirectVar[2]);
    // Chỉ theo location.href / location.replace khi trang là vỏ chuyển hướng mỏng (tránh bám theo script quảng cáo).
    const stripped = raw.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<style\b[\s\S]*?<\/style>/gi, "");
    if (textFromHtml(stripped).replace(/\s+/g, " ").trim().length <= 200) {
      const locationAssign = /\b(?:window\.)?location(?:\.href\s*=|\.(?:replace|assign)\s*\()\s*(["'])(https?:\/\/[^"'<>\s]+)\1/i.exec(raw);
      if (locationAssign) candidates.push(locationAssign[2]);
    }
  }
  const metaRefresh = /<meta\b[^>]*http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"';\s>]+)/i.exec(raw);
  if (metaRefresh) candidates.push(metaRefresh[1]);
  for (const candidate of candidates) {
    try {
      const resolved = new URL(candidate, baseUrl).toString();
      return assertPublicHttpUrl(resolved).toString();
    } catch (_error) { /* bỏ qua link chuyển hướng không hợp lệ hoặc nội bộ */ }
  }
  return "";
}

function stripSiteSuffix(title, { h1Text, siteName }) {
  const separator = /^\s*[-|–—:·»]\s*\S/;
  if (h1Text && title !== h1Text && title.startsWith(h1Text) && separator.test(title.slice(h1Text.length))) return h1Text;
  const site = String(siteName || "").trim();
  if (!site) return title;
  const escaped = site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return title.replace(new RegExp(`\\s*[-|–—·»]\\s*(?:Báo\\s+)?${escaped}\\s*$`, "i"), "") || title;
}

function extractArticleFromHtml(html, pageUrl) {
  const document = parseDocument(String(html || ""), { decodeEntities: true });
  const meta = readMeta(document);
  const ld = readJsonLdArticle(document);
  const titleElement = DomUtils.getElementsByTagName("title", document, true, 1)[0];
  const firstH1 = DomUtils.getElementsByTagName("h1", document, true, 1)[0];
  const h1Text = firstH1 ? DomUtils.textContent(firstH1).replace(/\s+/g, " ").trim() : "";
  const rawTitle = String(
    meta["og:title"] || ld.headline || meta["twitter:title"] || h1Text
    || (titleElement ? DomUtils.textContent(titleElement) : ""),
  ).replace(/\s+/g, " ").trim();
  const cleanTitle = stripSiteSuffix(rawTitle, { h1Text, siteName: meta["og:site_name"] });
  const title = textFromHtml(cleanTitle).trim();
  removeAlwaysNoisyTags(document);
  const root = findContentRoot(document);
  let contentHtml = "";
  let fallbackImage = "";
  if (root) {
    cleanContentRoot(root, { baseUrl: pageUrl, title: cleanTitle });
    contentHtml = sanitizeArticleHtml(DomUtils.getInnerHTML(root));
    fallbackImage = firstImage(root);
  }
  if (textFromHtml(contentHtml).length < MIN_CONTENT_TEXT && ld.articleBody) {
    contentHtml = sanitizeArticleHtml(paragraphsFromText(ld.articleBody));
  }
  if (textFromHtml(contentHtml).length < MIN_CONTENT_TEXT && extractVideoUrls(contentHtml).length === 0) {
    throw new Error("Không tìm thấy nội dung bài viết trong trang này");
  }
  const timeElement = DomUtils.findOne((element) => element.name === "time" && Boolean(attr(element, "datetime")), document.children);
  const plainText = textFromHtml(contentHtml).replace(/\s+/g, " ");
  return {
    title: title || "Bài viết chưa có tiêu đề",
    excerpt: textFromHtml(meta["og:description"] || meta.description || ld.description || "").trim()
      || `${plainText.slice(0, 200).trim()}${plainText.length > 200 ? "…" : ""}`,
    contentHtml,
    coverImage: absoluteUrl(meta["og:image"] || meta["og:image:url"] || jsonLdImage(ld.image) || meta["twitter:image"] || fallbackImage, pageUrl),
    publishedAt: normalizePublishedAt(
      meta["article:published_time"], ld.datePublished, meta.pubdate, meta.date,
      timeElement ? attr(timeElement, "datetime") : "",
    ),
    modifiedAt: normalizePublishedAt(meta["article:modified_time"], ld.dateModified, meta["og:updated_time"], ""),
  };
}

function buildHtmlPost(article, pageUrl) {
  const sourceUrl = canonicalArticleUrl(pageUrl);
  const slug = slugFromUrl(sourceUrl, article.title);
  return {
    id: `url-${shortHash(sourceUrl)}`,
    sourceId: null,
    sourceUrl,
    slug,
    permalink: buildPostPermalink(slug, article.publishedAt),
    title: article.title,
    excerpt: article.excerpt,
    contentHtml: article.contentHtml,
    coverImage: article.coverImage,
    coverAlt: "",
    videos: extractVideoUrls(article.contentHtml),
    status: "published",
    publishedAt: article.publishedAt,
    modifiedAt: article.modifiedAt,
    createdAt: new Date().toISOString(),
  };
}

function buildWordPressPost(item) {
  const post = normalizeWordPressPost(item);
  const origin = new URL(String(item.link)).origin;
  // ID gốc của WordPress chỉ là số thứ tự trong từng site: site lạ phải có namespace riêng
  // để không đè lên bài cùng số của các nguồn đã cấu hình.
  if (!SOURCE_ORIGINS.includes(origin)) {
    post.id = `wp-${slugify(new URL(origin).hostname)}-${Number(item.id)}`;
  }
  const hasMedia = post.videos.length > 0 || /<img\b[^>]*\bsrc=/i.test(post.contentHtml);
  if (textFromHtml(post.contentHtml).length === 0 && !hasMedia) throw new Error("Bài viết WordPress không có nội dung");
  return post;
}

function validateClientWordPressItem(item, articleUrl) {
  if (!item || typeof item !== "object" || !Number.isInteger(Number(item.id))) throw new Error("Bài viết nguồn không hợp lệ");
  if (JSON.stringify(item).length > 5_000_000) throw new Error("Bài viết nguồn vượt quá dung lượng cho phép");
  let link;
  try { link = new URL(String(item.link || "")); } catch (_error) { throw new Error("Liên kết bài viết nguồn không hợp lệ"); }
  if (!SOURCE_ORIGINS.includes(link.origin) || link.origin !== new URL(articleUrl).origin) {
    throw new Error("Bài viết không thuộc nguồn được phép");
  }
  return { ...item };
}

function wordPressItemFromJson(text) {
  let item;
  try { item = JSON.parse(String(text || "").replace(/^\uFEFF/, "")); } catch (_error) { return null; }
  if (!item || typeof item !== "object" || !Number.isInteger(Number(item.id)) || !item.content) return null;
  return item;
}

async function crawlArticleUrl(input, options = {}) {
  const fetchText = options.fetchText || createSafeFetcher();
  const articleUrl = assertPublicHttpUrl(input).toString();
  const depth = Number(options.depth) || 0;
  const visited = new Set(options.visited || []);
  visited.add(articleUrl);

  const followUrl = async (target) => {
    if (!target || depth >= 3 || visited.has(target)) return null;
    return crawlArticleUrl(target, { ...options, depth: depth + 1, visited, clientItem: undefined });
  };

  const followItemRedirect = async (item, fallbackBaseUrl) => {
    const base = String(item?.link || fallbackBaseUrl || articleUrl);
    const target = getWordPressRedirectTarget({ ...item, link: base }, { allowCrossOrigin: true })
      || extractRedirectUrl(item?.content?.rendered, base);
    return followUrl(target);
  };

  if (options.clientItem !== undefined) {
    const item = validateClientWordPressItem(options.clientItem, articleUrl);
    const redirected = await followItemRedirect(item, articleUrl);
    if (redirected) return redirected;
    return { post: buildWordPressPost(item), method: "wordpress" };
  }

  const page = await fetchText(articleUrl);
  if (!page.ok) throw new Error(`Trang bài viết trả về mã ${page.status}${page.status === 403 ? " (trang có thể đang chặn crawler)" : ""}`);
  if (!/html|xml/i.test(page.contentType) && !/^\s*</.test(page.text)) throw new Error("Link này không phải trang HTML");

  const document = parseDocument(String(page.text || ""));
  const wordpressJsonUrl = findWordPressJsonUrl(document, page.url, page.linkHeader);
  if (wordpressJsonUrl) {
    try {
      const response = await fetchText(wordpressJsonUrl, { accept: "application/json" });
      const item = response.ok ? wordPressItemFromJson(response.text) : null;
      if (item) {
        const redirected = await followItemRedirect(item, page.url);
        if (redirected) return redirected;
        return { post: buildWordPressPost({ ...item, link: item.link || page.url }), method: "wordpress" };
      }
    } catch (_error) {
      // REST API bị chặn hoặc trả dữ liệu lạ thì vẫn còn cách đọc thẳng HTML bên dưới.
    }
  }
  try {
    const article = extractArticleFromHtml(page.text, page.url);
    return { post: buildHtmlPost(article, page.url), method: "html" };
  } catch (extractError) {
    const redirected = await followUrl(extractRedirectUrl(page.text, page.url));
    if (redirected) return redirected;
    throw extractError;
  }
}

module.exports = {
  buildHtmlPost,
  buildWordPressPost,
  canonicalArticleUrl,
  crawlArticleUrl,
  extractArticleFromHtml,
  extractRedirectUrl,
  findWordPressJsonUrl,
  slugFromUrl,
  slugify,
  validateClientWordPressItem,
};
