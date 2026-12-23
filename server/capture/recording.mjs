const MiB = 1024 * 1024;
const maxResources = 500;
const privateRoute = /(?:^|\/)(?:login|logout|sign[-_]?(?:in|out)|oauth2?|auth|authorize|callback|captcha|sms|otp|passwords?|sessions?|secrets?|credentials?|(?:access|api|refresh|id|auth)?[-_]?(?:tokens?|keys?))(?:[/.]|$)/i;
const privateKey = name => /(?:tokens?|secrets?|password(?:hash)?|passwd|credentials?|sessionid|cookies?|authorization|apikeys?|privatekey|accesskey|signature|csrf|xsrf)$|^(?:auth|session|pwd|otp|jwt|sig|bearer)$/.test(
  name.toLowerCase().replace(/[^a-z0-9]/g, ""));
const credential = /(?:\bBearer\s+[\w.-]{12,}|\beyJ[\w-]{12,}\.[\w-]{12,}\.[\w-]+|-----BEGIN [\w ]*PRIVATE KEY-----|[?#&](?:(?:access|refresh|id)?[_-]?token|signature|api[_-]?key|sessionid)=[\w.%+-])/i;
const assignment = /\b((?:access|refresh|auth|id)[_-]?token|api[_-]?key|client[_-]?secret|private[_-]?key|authorization|token|password)\b\\?["']?\s*[:=]\s*\\?["']([\w.+/=-]{6,})/gi;
const storage = /\b(?:document\.cookie\s*=\s*["'][\w.-]*(?:token|session|auth|sid)=\w|(?:session|local)Storage\.setItem\(\s*["'][\w.-]*(?:token|password|secret|session)["']\s*,\s*["'][^"']+)/i;
const loginForm = /<input\b[^>]{0,4096}\b(?:type\s*=\s*["']?password|autocomplete\s*=\s*["']?(?:(?:current|new)-password|one-time-code))\b/i;

const label = name => name.toLowerCase().replace(/[-_]/g, "");
function hasSecret(text) {
  if (credential.test(text) || storage.test(text)) return true;
  // Match label constants such as ApiKey="API_KEY" and token:"Access Token"
  // in localization bundles without treating them as credential assignments.
  for (const match of text.matchAll(assignment)) {
    const [, key, value] = match;
    if (label(key) === label(value)) continue;
    if (/^token$/i.test(key) && /^(?:select|access)$/i.test(value) &&
        /^ token["']/i.test(text.slice(match.index + match[0].length, match.index + match[0].length + 7))) continue;
    return true;
  }
  return false;
}

function publicURL(value) {
  if (value.length > 8192) return;
  const url = URL.parse(value);
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return;
  const path = decodeURIComponent(url.pathname + url.hash);
  if (privateRoute.test(path) || credential.test(path)) return;
  for (const [key, value] of url.searchParams) {
    if (privateKey(key) || /^(?:key|code|ticket)$/i.test(key) || credential.test(value)) return;
  }
  return url;
}

function kind(request, mime) {
  if (mime === "image/svg+xml") return "image"; // External SVG sprites may be classified as "other".
  switch (request.resourceType()) {
    case "script": return /(?:java|ecma)script$/.test(mime) && "script";
    case "stylesheet": return mime === "text/css" && "style";
    case "font": return "font";
    case "image": return mime.startsWith("image/") && "image";
    case "xhr":
    case "fetch": return /(?:\/|\+)json$/.test(mime) && "json";
  }
}

function mainFrame(request) {
  try {
    const frame = request.frame();
    if (!frame.parentFrame()) return frame;
  } catch {} // Some requests belong to workers or an uncommitted popup.
}

function stripSecrets(key, value) {
  if (typeof value === "number" && /tokens$/i.test(key)) return value;
  if (privateKey(key) || (typeof value === "string" && credential.test(value))) return;
  return value;
}

function decodeDocument(bytes, contentType) {
  if (!bytes?.length || bytes.length > 10 * MiB) return;
  const charset = /charset\s*=\s*["']?([\w.-]+)/i.exec(contentType)?.[1];
  const html = new TextDecoder(charset, { fatal: true }).decode(bytes);
  if (!loginForm.test(html) && !hasSecret(html)) return html;
}

// A client-side navigation can leave the initial document pointing at a
// completely different screen. Request only the current HTML through the
// capture browser's proxy. No scripts, subresources or API calls run here.
export async function pageDocument(page, record) {
  const location = publicURL(record.url), initial = publicURL(record.documentURL);
  if (!location || !initial || location.origin !== initial.origin || page.url() !== record.url) return;
  if (location.pathname === initial.pathname) return record.html;
  const source = page.context();
  const cookies = await source.cookies(location.href);
  const reader = await source.browser().newContext({ storageState: { cookies, origins: [] } });
  try {
    const response = await reader.request.get(location.href.split("#")[0], {
      headers: { Accept: "text/html" }, maxRedirects: 0, timeout: 5000,
    });
    const type = response.headers()["content-type"];
    // Some SPAs only serve HTML at the entry point. Their original shell
    // can still restore this route if it passes the normal offline checks.
    if (response.status() === 404 || response.status() === 405) return record.html;
    if (response.status() !== 200 || !/^text\/html(?:\s*;|$)/i.test(type)) return;
    return decodeDocument(await response.body(), type);
  } finally {
    await reader.close();
  }
}

// Keep only response handles during capture. Never reissue data requests
// or persist request headers and cookies in the saved page.
export function recordPage(context) {
  const pages = new WeakMap(), started = new WeakMap(), finished = new WeakSet();
  context.on("request", request => {
    const frame = mainFrame(request);
    const page = pages.get(frame);
    if (page && !request.isNavigationRequest())
      started.set(request, { generation: page.generation, url: frame.url() });
  });
  context.on("requestfinished", request => finished.add(request));
  context.on("response", response => {
    const request = response.request();
    const frame = mainFrame(request);
    if (!frame) return;
    const navigation = request.isNavigationRequest();
    if (navigation) pages.delete(frame);
    if (request.method() !== "GET" || response.status() !== 200) return;
    const mime = response.headers()["content-type"]?.split(";")[0].trim().toLowerCase() || "";
    if (navigation) {
      if (mime === "text/html")
        pages.set(frame, { generation: Symbol(), document: response, items: new Map() });
      return;
    }
    const page = pages.get(frame), source = started.get(request);
    if (!page || source?.generation !== page.generation || page.items.size >= maxResources || request.url().length > 8192) return;
    const type = kind(request, mime);
    if (type) page.items.set(request.url(), { response, type, mime, source: source.url });
  });

  return async page => {
    const frame = page.mainFrame(), current = pages.get(frame);
    if (!current) return null;
    const url = page.url(), documentURL = current.document.url();
    const deadline = Date.now() + 5000;
    let remaining = 50 * MiB;
    async function read(response, limit) {
      const available = Math.min(limit, remaining);
      if (!finished.has(response.request()) || Number(response.headers()["content-length"]) > available) return;
      let timer;
      try {
        const body = await Promise.race([response.body(), new Promise(resolve => {
          timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
        })]);
        if (!body?.length || body.length > available) return;
        remaining -= body.length;
        return body;
      } finally {
        clearTimeout(timer);
      }
    }
    try {
      const location = publicURL(url);
      if (!location || publicURL(documentURL)?.origin !== location.origin) return null;
      const bytes = await read(current.document, 10 * MiB);
      if (!bytes) return null;
      const html = decodeDocument(bytes, current.document.headers()["content-type"]);
      if (!html) return null;
      const resources = new Map();
      for (const { response, type, mime, source } of [...current.items.values()]) {
        if (!remaining || resources.size >= maxResources || Date.now() >= deadline) break;
        // SPA navigations can share code, but not data from a previous screen.
        if (type === "json" && source !== url) continue;
        try {
          const aliases = [];
          for (let r = response.request(); r; r = r.redirectedFrom()) {
            const target = publicURL(r.url());
            if (!target || r.method() !== "GET" || (type === "json" && target.origin !== location.origin)) {
              aliases.length = 0;
              break;
            }
            aliases.push(target.href.split("#")[0]);
          }
          if (!aliases.length) continue;
          let body = await read(response, type === "json" ? MiB : 10 * MiB);
          if (!body) continue;
          if (type === "json") body = Buffer.from(JSON.stringify(JSON.parse(body.toString(), stripSecrets)));
          if (type === "script" && hasSecret(body.toString())) continue;
          const item = { type, mime, body };
          for (const key of aliases) if (resources.size < maxResources) resources.set(key, item);
        } catch {} // A missing or malformed resource is never fetched again.
      }
      return pages.get(frame) === current && page.url() === url ? { url, documentURL, html, resources } : null;
    } catch {
      return null;
    }
  };
}
