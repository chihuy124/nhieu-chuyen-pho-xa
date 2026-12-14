const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const zlib = require("node:zlib");

const {
  assertPublicHttpUrl,
  createSafeFetcher,
  createSafeLookup,
  decodeBody,
  isPublicIp,
} = require("../lib/safe-fetch");
const {
  canonicalArticleUrl,
  crawlArticleUrl,
  extractArticleFromHtml,
  findWordPressJsonUrl,
  slugFromUrl,
  slugify,
  validateClientWordPressItem,
} = require("../lib/crawl-url");
const { createCrawlUrlHandler } = require("../lib/api-admin/crawl-url");
const { createMemoryKv } = require("../lib/kv");
const { getPost, savePost } = require("../lib/content-store");
const { parseDocument } = require("htmlparser2");

const LONG_TEXT = "Nội dung bài viết rất dài để vượt ngưỡng nhận diện của bộ trích xuất. ".repeat(4);

function articleHtml({ head = "", body = "" } = {}) {
  return `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
}

function fakeFetcher(routes) {
  const calls = [];
  const fetchText = async (url, options = {}) => {
    calls.push({ url, accept: options.accept });
    const route = routes[url];
    if (!route) return { ok: false, status: 404, url, contentType: "text/html", text: "" };
    if (route instanceof Error) throw route;
    return { ok: true, status: 200, url: route.url || url, contentType: route.contentType || "text/html; charset=utf-8", text: route.text, ...route };
  };
  return { fetchText, calls };
}

test("SSRF guard blocks private, loopback, metadata and odd URLs", () => {
  assert.equal(isPublicIp("8.8.8.8"), true);
  assert.equal(isPublicIp("2606:4700:4700::1111"), true);
  assert.equal(isPublicIp("::ffff:8.8.8.8"), true);
  for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "not-an-ip"]) {
    assert.equal(isPublicIp(address), false, address);
  }
  assert.equal(assertPublicHttpUrl("https://example.com/a#frag").toString(), "https://example.com/a");
  assert.throws(() => assertPublicHttpUrl("nope"), /không hợp lệ/);
  assert.throws(() => assertPublicHttpUrl("ftp://example.com/a"), /http/);
  assert.throws(() => assertPublicHttpUrl("https://user:pass@example.com/"), /đăng nhập/);
  assert.throws(() => assertPublicHttpUrl("https://example.com:8443/"), /cổng/);
  assert.throws(() => assertPublicHttpUrl("http://localhost/"), /nội bộ/);
  assert.throws(() => assertPublicHttpUrl("http://metadata.google.internal/"), /nội bộ/);
  assert.throws(() => assertPublicHttpUrl("http://169.254.169.254/latest"), /nội bộ/);
  assert.throws(() => assertPublicHttpUrl("http://[::1]/"), /nội bộ/);
  assert.throws(() => assertPublicHttpUrl("http://intranet/"), /không hợp lệ/);
});

test("safe lookup rejects hostnames that resolve to private addresses", async () => {
  const lookupWith = (addresses) => createSafeLookup(isPublicIp, (_host, _options, callback) => callback(null, addresses));
  const resolve = (lookup, options) => new Promise((done) => lookup("example.com", options, (...args) => done(args)));
  const [blocked] = await resolve(lookupWith([{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }]), {});
  assert.equal(blocked.code, "EBLOCKEDADDRESS");
  const [emptyError] = await resolve(lookupWith([]), {});
  assert.equal(emptyError.code, "EBLOCKEDADDRESS");
  const [error, address, family] = await resolve(lookupWith([{ address: "93.184.216.34", family: 4 }]), {});
  assert.equal(error, null);
  assert.equal(address, "93.184.216.34");
  assert.equal(family, 4);
  const [allError, all] = await resolve(lookupWith([{ address: "93.184.216.34", family: 4 }]), { all: true });
  assert.equal(allError, null);
  assert.deepEqual(all, [{ address: "93.184.216.34", family: 4 }]);
  const failing = createSafeLookup(isPublicIp, (_host, _options, callback) => callback(Object.assign(new Error("nx"), { code: "ENOTFOUND" })));
  const [lookupError] = await new Promise((done) => failing("example.com", (...args) => done(args)));
  assert.equal(lookupError.code, "ENOTFOUND");
});

test("safe fetcher refuses to connect to loopback servers", async () => {
  const server = http.createServer((_req, res) => res.end("secret"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const fetchText = createSafeFetcher({
      validateUrl: (value) => new URL(value),
      resolver: (_host, _options, callback) => callback(null, [{ address: "127.0.0.1", family: 4 }]),
    });
    await assert.rejects(fetchText(`http://rebind.test:${port}/`), /nội bộ/);
    const notFound = createSafeFetcher({
      validateUrl: (value) => new URL(value),
      resolver: (_host, _options, callback) => callback(Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" })),
    });
    await assert.rejects(notFound(`http://missing.test:${port}/`), /Không tìm thấy tên miền/);
  } finally {
    server.close();
  }
});

test("safe fetcher follows validated redirects, decompresses and enforces size limits", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/redirect") { res.writeHead(301, { location: "/article" }); return res.end(); }
    if (req.url === "/loop") { res.writeHead(302, { location: "/loop" }); return res.end(); }
    if (req.url === "/escape") { res.writeHead(302, { location: "http://evil.test/" }); return res.end(); }
    if (req.url === "/big") { res.writeHead(200, { "content-type": "text/html" }); return res.end("x".repeat(5000)); }
    if (req.url === "/latin") { res.writeHead(200, { "content-type": "text/html; charset=windows-1252" }); return res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9])); }
    if (req.url === "/deflate") { res.writeHead(200, { "content-type": "text/html", "content-encoding": "deflate" }); return res.end(zlib.deflateSync("deflated")); }
    if (req.url === "/br") { res.writeHead(200, { "content-type": "text/html", "content-encoding": "br" }); return res.end(zlib.brotliCompressSync("brotli")); }
    if (req.url === "/slow") return setTimeout(() => res.end("late"), 500);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" });
    return res.end(zlib.gzipSync("<p>Xin chào</p>"));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://local.test:${port}`;
  const options = {
    isAllowedAddress: () => true,
    resolver: (_host, _options, callback) => callback(null, [{ address: "127.0.0.1", family: 4 }]),
    validateUrl: (value) => {
      const url = new URL(value);
      if (url.hostname !== "local.test") throw new Error("Link bài viết trỏ tới địa chỉ nội bộ");
      return url;
    },
    maxBytes: 1000,
  };
  try {
    const fetchText = createSafeFetcher(options);
    const page = await fetchText(`${base}/redirect`);
    assert.equal(page.ok, true);
    assert.equal(page.url, `${base}/article`);
    assert.equal(page.text, "<p>Xin chào</p>");
    assert.equal((await fetchText(`${base}/latin`)).text, "café");
    assert.equal((await fetchText(`${base}/deflate`)).text, "deflated");
    assert.equal((await fetchText(`${base}/br`)).text, "brotli");
    await assert.rejects(fetchText(`${base}/loop`), /chuyển hướng quá nhiều/);
    await assert.rejects(fetchText(`${base}/escape`), /nội bộ/);
    await assert.rejects(fetchText(`${base}/big`), /quá lớn/);
    await assert.rejects(createSafeFetcher({ ...options, timeoutMs: 50 })(`${base}/slow`), /Hết thời gian/);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test("body decoding sniffs meta charset and falls back to utf-8", () => {
  assert.equal(decodeBody(Buffer.from('<meta charset="utf-8">Tiếng Việt'), ""), '<meta charset="utf-8">Tiếng Việt');
  assert.equal(decodeBody(Buffer.from("Tiếng Việt"), "text/html; charset=bogus-charset"), "Tiếng Việt");
});

test("slug and canonical helpers produce stable Vietnamese slugs", () => {
  assert.equal(slugify("Đường phố Sài Gòn hôm nay!"), "duong-pho-sai-gon-hom-nay");
  assert.equal(slugFromUrl("https://site.vn/tin/xe-may-bi-chay.html", "x"), "xe-may-bi-chay");
  assert.equal(slugFromUrl("https://site.vn/tin/12345", "Tiêu đề bài"), "tieu-de-bai");
  assert.equal(slugFromUrl("https://site.vn/tin/%E0%A4%A", "x"), "e0-a4-a");
  assert.match(slugFromUrl("https://site.vn/!!!", "!!"), /^bai-viet-[0-9a-f]{8}$/);
  assert.match(slugFromUrl("https://site.vn/", ""), /^bai-viet-[0-9a-f]{8}$/);
  assert.equal(
    canonicalArticleUrl("https://site.vn/a?id=3&utm_source=fb&fbclid=xyz#top"),
    "https://site.vn/a?id=3",
  );
});

test("generic HTML extraction reads metadata, content and fixes lazy images", () => {
  const html = articleHtml({
    head: `
      <title>Tiêu đề thẻ title</title>
      <meta property="og:title" content="Xe máy bốc cháy giữa phố">
      <meta property="og:description" content="Mô tả ngắn">
      <meta property="og:image" content="/images/cover.jpg">
      <meta property="article:published_time" content="2026-12-10T08:30:00+07:00">
      <script>window.tracking = true;</script>`,
    body: `
      <header><nav>Menu</nav></header>
      <article>
        <h1>Xe máy bốc cháy giữa phố</h1>
        <div class="entry-content">
          <p>${LONG_TEXT}</p>
          <img src="data:image/gif;base64,R0lGOD" data-src="/uploads/a.jpg" data-srcset="/uploads/a.jpg 1x, /uploads/a@2x.jpg 2x">
          <img data-src="data:image/gif;base64,AA">
          <p><a href="/khac">Bài khác</a> <a href="javascript:alert(1)">xấu</a></p>
          <video src="/v.mp4" poster="/p.jpg"></video>
          <div class="share-buttons">Chia sẻ Facebook</div>
          <script>alert(1)</script>
        </div>
      </article>
      <aside>Sidebar</aside>`,
  });
  const article = extractArticleFromHtml(html, "https://news.example/tin/xe-chay");
  assert.equal(article.title, "Xe máy bốc cháy giữa phố");
  assert.equal(article.excerpt, "Mô tả ngắn");
  assert.equal(article.coverImage, "https://news.example/images/cover.jpg");
  assert.equal(article.publishedAt, "2026-12-10T08:30:00+07:00");
  assert.match(article.contentHtml, /src="https:\/\/news\.example\/uploads\/a\.jpg"/);
  assert.match(article.contentHtml, /https:\/\/news\.example\/uploads\/a@2x\.jpg 2x/);
  assert.match(article.contentHtml, /href="https:\/\/news\.example\/khac"/);
  assert.match(article.contentHtml, /src="https:\/\/news\.example\/v\.mp4"/);
  assert.doesNotMatch(article.contentHtml, /Chia sẻ Facebook|alert|Sidebar|Menu|javascript|data:image/);
});

test("generic extraction falls back to JSON-LD, paragraph density and errors on empty pages", () => {
  const jsonLd = articleHtml({
    head: `<script type="application/ld+json">{"@graph":[{"@type":"WebPage","name":"x"},{"@type":["NewsArticle"],"headline":"Tin JSON-LD","datePublished":"2026-12-09T10:00:00Z","dateModified":"2026-12-09T11:00:00Z","image":[{"url":"https://cdn.example/a.jpg"}],"description":"Mô tả LD","articleBody":"${LONG_TEXT}\\n\\nĐoạn hai <b>đậm</b>"}]}</script>
      <script type="application/ld+json">{broken</script>`,
    body: "<div>Trang trống</div>",
  });
  const fromLd = extractArticleFromHtml(jsonLd, "https://ld.example/tin");
  assert.equal(fromLd.title, "Tin JSON-LD");
  assert.equal(fromLd.coverImage, "https://cdn.example/a.jpg");
  assert.equal(fromLd.publishedAt, "2026-12-09T10:00:00Z");
  assert.equal(fromLd.modifiedAt, "2026-12-09T11:00:00Z");
  assert.match(fromLd.contentHtml, /<p>Đoạn hai &lt;b&gt;đậm&lt;\/b&gt;<\/p>/);

  const dense = articleHtml({
    body: `<h1>Tiêu đề H1</h1><div class="wrap"><div class="text"><p>${LONG_TEXT}</p><p>Đoạn cuối</p><img src="https://img.example/x.jpg"></div></div><time datetime="2026-12-08">8/12</time>`,
  });
  const fromDensity = extractArticleFromHtml(dense, "https://dense.example/a");
  assert.equal(fromDensity.title, "Tiêu đề H1");
  assert.equal(fromDensity.coverImage, "https://img.example/x.jpg");
  assert.equal(fromDensity.publishedAt, "2026-12-08");
  assert.match(fromDensity.excerpt, /…$/);

  const noTitle = extractArticleFromHtml(articleHtml({ body: `<main><p>${LONG_TEXT}</p></main>` }), "https://x.example/a");
  assert.equal(noTitle.title, "Bài viết chưa có tiêu đề");
  assert.ok(Number.isFinite(Date.parse(noTitle.publishedAt)));

  assert.throws(() => extractArticleFromHtml(articleHtml({ body: "<p>Ngắn</p>" }), "https://x.example/a"), /Không tìm thấy nội dung/);
});

test("article titles drop site-name suffixes and the duplicated heading", () => {
  const body = `<article><h1>Tin chính</h1><p>${LONG_TEXT}</p></article>`;
  const fromH1 = extractArticleFromHtml(articleHtml({ head: '<meta property="og:title" content="Tin chính - Báo Mẫu">', body }), "https://a.example/x");
  assert.equal(fromH1.title, "Tin chính");
  assert.doesNotMatch(fromH1.contentHtml, /Tin chính/);
  const fromSiteName = extractArticleFromHtml(articleHtml({
    head: '<meta property="og:title" content="Tin phụ | Báo Mẫu (VN)"><meta property="og:site_name" content="Mẫu (VN)">',
    body: `<main><p>${LONG_TEXT}</p></main>`,
  }), "https://a.example/x");
  assert.equal(fromSiteName.title, "Tin phụ");
  const untouched = extractArticleFromHtml(articleHtml({
    head: '<meta property="og:title" content="A &amp; B"><meta property="og:site_name" content="Khác">',
    body: `<main><p>${LONG_TEXT}</p></main>`,
  }), "https://a.example/x");
  assert.equal(untouched.title, "A &amp; B");
});

test("WordPress JSON alternate link must stay on the article origin", () => {
  const doc = (href) => parseDocument(`<link rel="alternate" type="application/json" href="${href}">`);
  assert.equal(
    findWordPressJsonUrl(doc("https://wp.example/wp-json/wp/v2/posts/42"), "https://wp.example/bai-viet/"),
    "https://wp.example/wp-json/wp/v2/posts/42?_embed=1",
  );
  assert.equal(
    findWordPressJsonUrl(doc("https://wp.example/?rest_route=/wp/v2/pages/7"), "https://wp.example/p"),
    "https://wp.example/?rest_route=%2Fwp%2Fv2%2Fpages%2F7&_embed=1",
  );
  assert.equal(findWordPressJsonUrl(doc("https://evil.example/wp-json/wp/v2/posts/42"), "https://wp.example/a"), "");
  assert.equal(findWordPressJsonUrl(doc("https://wp.example/wp-json/wp/v2/users/1"), "https://wp.example/a"), "");
  assert.equal(findWordPressJsonUrl(doc("http://[bad"), "https://wp.example/a"), "");
});

test("crawlArticleUrl prefers the WordPress REST API and namespaces foreign IDs", async () => {
  const pageUrl = "https://wp.example/2026/12/10/bai-hay/";
  const jsonUrl = "https://wp.example/wp-json/wp/v2/posts/42?_embed=1";
  const { fetchText, calls } = fakeFetcher({
    [pageUrl]: { text: `<html><head><link rel="alternate" type="application/json" href="https://wp.example/wp-json/wp/v2/posts/42"></head><body></body></html>` },
    [jsonUrl]: {
      contentType: "application/json",
      text: JSON.stringify({ id: 42, slug: "bai-hay", date: "2026-12-10T09:00:00", link: pageUrl, title: { rendered: "Bài hay" }, content: { rendered: `<p>${LONG_TEXT}</p>` }, excerpt: { rendered: "" } }),
    },
  });
  const result = await crawlArticleUrl(pageUrl, { fetchText });
  assert.equal(result.method, "wordpress");
  assert.equal(result.post.id, "wp-wp-example-42");
  assert.equal(result.post.title, "Bài hay");
  assert.equal(calls[1].accept, "application/json");

  const known = fakeFetcher({
    "https://honghotduong.com/2026/12/10/a/": { text: '<link rel="alternate" type="application/json" href="/wp-json/wp/v2/posts/9">' },
    "https://honghotduong.com/wp-json/wp/v2/posts/9?_embed=1": { text: JSON.stringify({ id: 9, slug: "a", date: "2026-12-10T09:00:00", title: { rendered: "A" }, content: { rendered: "<p>Nội dung</p>" } }) },
  });
  const knownResult = await crawlArticleUrl("https://honghotduong.com/2026/12/10/a/", { fetchText: known.fetchText });
  assert.equal(knownResult.post.id, "wp-honghotduong-com-9");
});

test("crawlArticleUrl falls back to HTML when the REST API fails and reports HTTP errors", async () => {
  const pageUrl = "https://news.example/tin-nong";
  const html = articleHtml({
    head: '<link rel="alternate" type="application/json" href="https://news.example/wp-json/wp/v2/posts/5"><meta property="og:title" content="Tin nóng">',
    body: `<article><p>${LONG_TEXT}</p></article>`,
  });
  const failing = fakeFetcher({
    [pageUrl]: { text: html, url: `${pageUrl}?utm_source=fb` },
    "https://news.example/wp-json/wp/v2/posts/5?_embed=1": new Error("blocked"),
  });
  const result = await crawlArticleUrl(pageUrl, { fetchText: failing.fetchText });
  assert.equal(result.method, "html");
  assert.equal(result.post.sourceUrl, pageUrl);
  assert.match(result.post.id, /^url-[0-9a-f]{16}$/);
  assert.equal(result.post.slug, "tin-nong");
  assert.equal(result.post.status, "published");

  const emptyJson = fakeFetcher({
    [pageUrl]: { text: html },
    "https://news.example/wp-json/wp/v2/posts/5?_embed=1": { text: "not json" },
  });
  assert.equal((await crawlArticleUrl(pageUrl, { fetchText: emptyJson.fetchText })).method, "html");

  const blocked = async (url) => ({ ok: false, status: 403, url, contentType: "text/html", text: "" });
  await assert.rejects(crawlArticleUrl(pageUrl, { fetchText: blocked }), /mã 403 \(trang có thể đang chặn crawler\)/);
  const missing = async (url) => ({ ok: false, status: 404, url, contentType: "text/html", text: "" });
  await assert.rejects(crawlArticleUrl(pageUrl, { fetchText: missing }), /mã 404$/);
  const pdf = async (url) => ({ ok: true, status: 200, url, contentType: "application/pdf", text: "%PDF" });
  await assert.rejects(crawlArticleUrl(pageUrl, { fetchText: pdf }), /không phải trang HTML/);
  await assert.rejects(crawlArticleUrl("http://127.0.0.1/", { fetchText: blocked }), /nội bộ/);
});

test("client-provided WordPress items are limited to configured sources and follow redirect posts", async () => {
  const url = "https://nhieuchuyenduongpho.com/2026/12/10/bai/";
  const item = { id: 77, slug: "bai", date: "2026-12-10T08:00:00", link: url, title: { rendered: "Bài" }, content: { rendered: "<p>Có nội dung</p>" } };
  const result = await crawlArticleUrl(url, { clientItem: item, fetchText: async () => assert.fail("must not fetch") });
  assert.equal(result.post.id, "wp-77");
  assert.throws(() => validateClientWordPressItem(null, url), /không hợp lệ/);
  assert.throws(() => validateClientWordPressItem({ ...item, link: "bad" }, url), /Liên kết/);
  assert.throws(() => validateClientWordPressItem({ ...item, link: "https://evil.example/x" }, url), /không thuộc nguồn/);
  assert.throws(() => validateClientWordPressItem(item, "https://honghotduong.com/x"), /không thuộc nguồn/);
  assert.throws(() => validateClientWordPressItem({ ...item, big: "x".repeat(5_000_001) }, url), /dung lượng/);
  await assert.rejects(
    crawlArticleUrl(url, { clientItem: { ...item, content: { rendered: "" } }, fetchText: async () => assert.fail() }),
    /không có nội dung/,
  );

  const target = "https://nhieuchuyenduongpho.com/2026/12/10/that-su/";
  const redirectItem = {
    ...item,
    content: { rendered: `<!doctype html><html><script>const redirectURL = "${target}";</script></html>` },
  };
  const { fetchText } = fakeFetcher({ [target]: { text: articleHtml({ head: '<meta property="og:title" content="Bài thật">', body: `<article><p>${LONG_TEXT}</p></article>` }) } });
  const redirected = await crawlArticleUrl(url, { clientItem: redirectItem, fetchText });
  assert.equal(redirected.post.title, "Bài thật");
  assert.equal(redirected.method, "html");

  const redirectViaApi = fakeFetcher({
    "https://wp.example/a": { text: '<link rel="alternate" type="application/json" href="/wp-json/wp/v2/posts/1">' },
    "https://wp.example/wp-json/wp/v2/posts/1?_embed=1": { text: JSON.stringify({ id: 1, link: "https://wp.example/a", content: { rendered: '<!doctype html><script>var redirectURL = "https://wp.example/b";</script>' } }) },
    "https://wp.example/b": { text: articleHtml({ head: '<meta property="og:title" content="Đích">', body: `<article><p>${LONG_TEXT}</p></article>` }) },
  });
  assert.equal((await crawlArticleUrl("https://wp.example/a", { fetchText: redirectViaApi.fetchText })).post.title, "Đích");
});

test("crawlArticleUrl follows cross-domain redirect wrappers, Link headers and video-only posts safely", async () => {
  const wrapperUrl = "https://wrapper.example/2026/12/13/tai-sieu-thi/";
  const targetUrl = "https://target.example/2026/12/13/bai-that/";
  const crossDomain = fakeFetcher({
    [wrapperUrl]: {
      text: "<html><head></head><body></body></html>",
      linkHeader: '<https://wrapper.example/wp-json/wp/v2/posts/10>; rel="alternate"; type="application/json"',
    },
    "https://wrapper.example/wp-json/wp/v2/posts/10?_embed=1": {
      contentType: "application/json",
      text: JSON.stringify({
        id: 10,
        link: wrapperUrl,
        title: { rendered: "Tại siêu thị" },
        content: { rendered: `<!DOCTYPE html><script>const redirectURL = "${targetUrl}";</script><body><button>TIẾP TỤC XEM</button></body>` },
      }),
    },
    [targetUrl]: {
      text: '<html><head><link rel="alternate" type="application/json" href="https://target.example/wp-json/wp/v2/posts/99"></head><body></body></html>',
    },
    "https://target.example/wp-json/wp/v2/posts/99?_embed=1": {
      contentType: "application/json",
      text: JSON.stringify({
        id: 99,
        slug: "bai-that",
        date: "2026-12-13T08:00:00",
        link: targetUrl,
        title: { rendered: "Bài video thật" },
        content: { rendered: '<figure><video controls src="https://cdn.example/clip.mp4"></video></figure>' },
      }),
    },
  });
  const result = await crawlArticleUrl(wrapperUrl, { fetchText: crossDomain.fetchText });
  assert.equal(result.method, "wordpress");
  assert.equal(result.post.id, "wp-target-example-99");
  assert.equal(result.post.title, "Bài video thật");
  assert.deepEqual(result.post.videos, ["https://cdn.example/clip.mp4"]);

  // HTML thin redirect wrapper + video-only HTML fallback
  const htmlWrapper = fakeFetcher({
    "https://short.example/go": { text: '<html><head><meta http-equiv="refresh" content="0;url=https://video.example/v"></head><body>Tiếp tục xem</body></html>' },
    "https://video.example/v": { text: articleHtml({ head: '<meta property="og:title" content="Clip nóng">', body: '<article><video src="https://cdn.example/v.mp4"></video></article>' }) },
  });
  const videoResult = await crawlArticleUrl("https://short.example/go", { fetchText: htmlWrapper.fetchText });
  assert.equal(videoResult.method, "html");
  assert.equal(videoResult.post.title, "Clip nóng");
  assert.deepEqual(videoResult.post.videos, ["https://cdn.example/v.mp4"]);

  // Private redirect targets are ignored and never fetched
  const ssrfWrapper = fakeFetcher({
    "https://bad.example/go": { text: '<html><script>window.location.href = "http://127.0.0.1/secret";</script><body>Tiếp tục xem</body></html>' },
  });
  await assert.rejects(crawlArticleUrl("https://bad.example/go", { fetchText: ssrfWrapper.fetchText }), /Không tìm thấy nội dung/);
});

function mockResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    getHeader(name) { return this.headers[name.toLowerCase()]; },
    end(value = "") { this.body += value; },
  };
}

function adminRequest(body, cookie) {
  return {
    method: "POST",
    body,
    headers: {
      cookie,
      host: "example.test",
      origin: "https://example.test",
      "x-forwarded-proto": "https",
      "x-admin-request": "1",
    },
    socket: { remoteAddress: "127.0.0.1" },
  };
}

async function adminCookie() {
  process.env.ADMIN_PASSWORD = "crawl-url-password";
  process.env.ADMIN_SESSION_SECRET = "crawl-url-secret-that-is-long-enough";
  const loginHandler = require("../lib/api-admin/login");
  const res = mockResponse();
  await loginHandler(adminRequest({ password: "crawl-url-password" }), res);
  return String(res.headers["set-cookie"]).split(";")[0];
}

test("crawl-url endpoint saves new posts, updates existing ones and avoids slug collisions", async () => {
  const cookie = await adminCookie();
  const client = createMemoryKv();
  const store = { getPost: (id) => getPost(id, client), savePost: (post) => savePost(post, client) };
  await savePost({ id: "manual-1", slug: "tin-nong", title: "Bài cũ", publishedAt: "2026-12-01T00:00:00Z", status: "published" }, client);
  const post = { id: "url-abcdef1234567890", slug: "tin-nong", permalink: "/2026/12/10/tin-nong/", title: "Tin nóng", publishedAt: "2026-12-10T00:00:00Z", status: "published" };
  const handler = createCrawlUrlHandler({
    store,
    checkRateLimit: async () => ({ allowed: true }),
    crawlArticleUrl: async (url, options) => {
      assert.equal(url, "https://news.example/tin-nong");
      assert.equal(options.clientItem, undefined);
      return { post, method: "html" };
    },
  });
  const first = mockResponse();
  await handler(adminRequest({ url: " https://news.example/tin-nong " }, cookie), first);
  const firstBody = JSON.parse(first.body);
  assert.equal(first.statusCode, 200);
  assert.equal(firstBody.data.created, true);
  assert.equal(firstBody.data.post.slug, "tin-nong-567890");
  assert.equal(firstBody.data.post.permalink, "/2026/12/10/tin-nong-567890/");

  const second = mockResponse();
  await handler(adminRequest({ url: "https://news.example/tin-nong" }, cookie), second);
  assert.equal(JSON.parse(second.body).data.created, false);

  const empty = mockResponse();
  await handler(adminRequest({ url: "" }, cookie), empty);
  assert.equal(empty.statusCode, 422);
  assert.match(JSON.parse(empty.body).error, /dán link/);

  const failing = createCrawlUrlHandler({
    store: { getPost: async () => null, savePost: async () => { throw new Error("KV lỗi"); } },
    checkRateLimit: async () => ({ allowed: true }),
    crawlArticleUrl: async () => ({ post, method: "html" }),
  });
  const failed = mockResponse();
  await failing(adminRequest({ url: "https://news.example/a" }, cookie), failed);
  assert.equal(failed.statusCode, 422);
  assert.equal(JSON.parse(failed.body).error, "KV lỗi");

  const limited = createCrawlUrlHandler({ checkRateLimit: async () => ({ allowed: false }) });
  const limitedRes = mockResponse();
  await limited(adminRequest({ url: "https://news.example/a" }, cookie), limitedRes);
  assert.equal(limitedRes.statusCode, 429);

  const unauthenticated = mockResponse();
  await handler(adminRequest({ url: "https://news.example/a" }, ""), unauthenticated);
  assert.equal(unauthenticated.statusCode, 401);
});
