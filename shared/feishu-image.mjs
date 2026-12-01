// Feishu puts short-lived asynccode URLs in the HTML clipboard.
export function isFeishuClipboardImage(src) {
  let url;
  try { url = new URL(src); } catch { return false; }
  return url.protocol === "https:" && !url.port && !url.username && !url.password &&
    /^(?:[a-z0-9-]+\.)+(?:feishu\.cn|larksuite\.com)$/.test(url.hostname) &&
    url.pathname.startsWith("/space/api/box/stream/download/asynccode/");
}
