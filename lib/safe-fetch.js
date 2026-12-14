const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const zlib = require("node:zlib");

// Link do admin dán vào có thể trỏ tới bất kỳ đâu, kể cả mạng nội bộ của máy chủ
// (metadata cloud, Redis, localhost). Mọi kết nối đi ra đều phải qua bộ lọc này.
const BLOCKED_SUBNETS = new net.BlockList();
[
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
].forEach(([address, prefix]) => BLOCKED_SUBNETS.addSubnet(address, prefix, "ipv4"));
[
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["100::", 64],
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
].forEach(([address, prefix]) => BLOCKED_SUBNETS.addSubnet(address, prefix, "ipv6"));

const MAX_REDIRECTS = 5;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 12_000;
const USER_AGENT = "Mozilla/5.0 (compatible; NCDP-Content-Sync/1.0)";

function isPublicIp(address) {
  let value = String(address || "").replace(/^\[|\]$/g, "").toLowerCase();
  // Địa chỉ IPv4 bọc trong IPv6 (::ffff:127.0.0.1 hoặc ::ffff:7f00:1) phải xét theo luật IPv4.
  const mapped = /^(?:0{0,4}:){0,5}:?ffff:(.+)$/.exec(value)?.[1];
  if (mapped && net.isIP(value) === 6) {
    if (net.isIP(mapped) === 4) {
      value = mapped;
    } else {
      const [high, low] = mapped.split(":").map((part) => Number.parseInt(part, 16));
      value = [high >> 8, high & 255, low >> 8, low & 255].join(".");
    }
  }
  const family = net.isIP(value);
  if (family === 4) return !BLOCKED_SUBNETS.check(value, "ipv4");
  if (family === 6) return !BLOCKED_SUBNETS.check(value, "ipv6");
  return false;
}

function assertPublicHttpUrl(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch (_error) { throw new Error("Link bài viết không hợp lệ"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Link bài viết phải bắt đầu bằng http:// hoặc https://");
  if (url.username || url.password) throw new Error("Link bài viết không được chứa thông tin đăng nhập");
  if (url.port) throw new Error("Link bài viết không được dùng cổng tuỳ chỉnh");
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".internal") || hostname.endsWith(".local")) {
    throw new Error("Link bài viết trỏ tới địa chỉ nội bộ");
  }
  if (net.isIP(hostname) && !isPublicIp(hostname)) throw new Error("Link bài viết trỏ tới địa chỉ nội bộ");
  if (!net.isIP(hostname) && !hostname.includes(".")) throw new Error("Link bài viết không hợp lệ");
  url.hash = "";
  return url;
}

function createSafeLookup(isAllowedAddress = isPublicIp, resolver = dns.lookup) {
  return function safeLookup(hostname, options, callback) {
    const lookupOptions = typeof options === "function" ? {} : { ...(options || {}) };
    const done = typeof options === "function" ? options : callback;
    resolver(hostname, { ...lookupOptions, all: true, verbatim: true }, (error, addresses) => {
      if (error) return done(error);
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length || list.some((entry) => !isAllowedAddress(entry.address))) {
        const blocked = new Error("Link bài viết trỏ tới địa chỉ nội bộ");
        blocked.code = "EBLOCKEDADDRESS";
        return done(blocked);
      }
      if (lookupOptions.all) return done(null, list);
      return done(null, list[0].address, list[0].family);
    });
  };
}

function detectCharset(contentType, buffer) {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(String(contentType || ""))?.[1];
  if (fromHeader) return fromHeader;
  const head = buffer.subarray(0, 4096).toString("latin1");
  return /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] || "utf-8";
}

function decodeBody(buffer, contentType) {
  const charset = detectCharset(contentType, buffer);
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch (_error) {
    return new TextDecoder("utf-8").decode(buffer);
  }
}

function decompressStream(response) {
  const encoding = String(response.headers["content-encoding"] || "").trim().toLowerCase();
  if (encoding === "gzip" || encoding === "x-gzip") return response.pipe(zlib.createGunzip());
  if (encoding === "deflate") return response.pipe(zlib.createInflate());
  if (encoding === "br") return response.pipe(zlib.createBrotliDecompress());
  return response;
}

function requestOnce(url, { accept, lookup, maxBytes, deadline }) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let timer;
    const resolve = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolvePromise(value); } };
    const reject = (error) => { if (!settled) { settled = true; clearTimeout(timer); rejectPromise(error); } };
    const transport = url.protocol === "https:" ? https : http;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(new Error("Hết thời gian tải link bài viết"));
      return;
    }
    const request = transport.request(url, {
      method: "GET",
      lookup,
      headers: {
        accept,
        "accept-encoding": "gzip, deflate, br",
        "accept-language": "vi-VN,vi;q=0.9,en;q=0.6",
        "user-agent": USER_AGENT,
      },
    });
    const abort = (error) => {
      reject(error);
      request.destroy();
    };
    timer = setTimeout(() => abort(new Error("Hết thời gian tải link bài viết")), remaining);
    request.on("error", reject);
    request.on("response", (response) => {
      response.on("error", reject);
      const status = response.statusCode || 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        resolve({ status, location: response.headers.location, headers: response.headers });
        return;
      }
      const chunks = [];
      let size = 0;
      const body = decompressStream(response);
      body.on("data", (chunk) => {
        if (settled) return;
        size += chunk.length;
        if (size > maxBytes) {
          abort(new Error("Trang bài viết quá lớn"));
          return;
        }
        chunks.push(chunk);
      });
      body.on("error", reject);
      body.on("end", () => {
        const buffer = Buffer.concat(chunks);
        resolve({ status, headers: response.headers, text: decodeBody(buffer, response.headers["content-type"]) });
      });
    });
    request.end();
  });
}

function createSafeFetcher(options = {}) {
  const lookup = createSafeLookup(options.isAllowedAddress || isPublicIp, options.resolver || dns.lookup);
  const validateUrl = options.validateUrl || assertPublicHttpUrl;
  const maxBytes = Number(options.maxBytes) || DEFAULT_MAX_BYTES;
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;
  return async function safeFetchText(input, { accept = "text/html,application/xhtml+xml" } = {}) {
    const deadline = Date.now() + timeoutMs;
    let url = validateUrl(input);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      let result;
      try {
        result = await requestOnce(url, { accept, lookup, maxBytes, deadline });
      } catch (error) {
        if (error?.code === "EBLOCKEDADDRESS") throw new Error(error.message);
        if (error?.code === "ENOTFOUND") throw new Error("Không tìm thấy tên miền của link bài viết");
        throw new Error(error?.message || "Không thể tải link bài viết");
      }
      if (result.location) {
        url = validateUrl(new URL(result.location, url).toString());
        continue;
      }
      return {
        status: result.status,
        ok: result.status >= 200 && result.status < 300,
        url: url.toString(),
        contentType: String(result.headers["content-type"] || ""),
        linkHeader: String(result.headers.link || ""),
        text: result.text,
      };
    }
    throw new Error("Link bài viết chuyển hướng quá nhiều lần");
  };
}

module.exports = {
  assertPublicHttpUrl,
  createSafeFetcher,
  createSafeLookup,
  decodeBody,
  isPublicIp,
};
