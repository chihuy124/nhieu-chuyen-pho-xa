const { isAllowedShopeeUrl, isAllowedTikTokUrl, normalizeTikTokProductUrl } = require("./security");

function banner2Platform(settings) {
  return settings?.banner2Platform === "shopee" ? "shopee" : "tiktok";
}

// Link banner 2 mang affiliate ID nên chỉ được giải ở server, không gửi kèm lúc tải trang.
function resolveBanner2Target(settings) {
  const platform = banner2Platform(settings);
  const rawTarget = String(settings?.shopeeUrl || "").trim();
  if (platform === "shopee") return isAllowedShopeeUrl(rawTarget) ? rawTarget : "";
  return isAllowedTikTokUrl(rawTarget) ? normalizeTikTokProductUrl(rawTarget) : "";
}

// Banner 1 hiện gần như ngay khi trang tải xong, nên việc bắt tay với sàn phải bắt đầu
// từ lúc trình duyệt đọc HTML. Đợi gọi xong API promo rồi mới bắt tay là quá muộn.
// Banner 2 đã được server giải sẵn link nên đích luôn là shopee.vn, không phải link rút gọn.
function promoPreconnectOrigins(settings) {
  if (!settings?.promoEnabled) return [];
  const origins = new Set();
  const add = (value) => {
    try { origins.add(new URL(String(value || "")).origin); } catch (_error) { /* Link hỏng thì bỏ qua. */ }
  };
  add(settings.defaultTikTokUrl);
  if (settings.shopeeEnabled) {
    if (banner2Platform(settings) === "shopee") origins.add("https://shopee.vn");
    else add(settings.shopeeUrl);
  }
  return [...origins];
}

function promoStorageKey(campaignId) {
  return `ncdp:promo-seen:${String(campaignId || "").trim()}`;
}

function shouldShowPromo({ campaignId, enabled, seen }) {
  return Boolean(String(campaignId || "").trim() && enabled && !seen);
}

module.exports = { banner2Platform, promoPreconnectOrigins, promoStorageKey, resolveBanner2Target, shouldShowPromo };
