import { parse, parseFragment, serialize } from "parse5";
import { init, parse as importsOf } from "es-module-lexer";
import { replayScript, wrapScript } from "./replay.mjs";
import { sprite } from "./snapshot.mjs";
import { describeView } from "../../shared/html-preview.mjs";

const attr = (el, name) => el.attrs.find(a => a.name === name)?.value;
function set(el, name, value) {
  const old = el.attrs.find(a => a.name === name);
  if (old) old.value = value;
  else el.attrs.push({ name, value });
}
const absolute = (raw, base) => raw && URL.parse(raw, base)?.href.split("#")[0];
const nameOf = entry => entry && entry.url;
const cssURL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/gi;

// Give modules stable names independent of their content hashes. This also
// handles circular imports without writing a file twice.
function moduleSource(source, base, names) {
  const edits = [];
  for (const { n, s, e, d } of importsOf(source)[0]) {
    if (!n || !/^(?:\.{1,2}\/|\/|https?:)/i.test(n)) continue;
    const name = names.get(absolute(n, base));
    if (name) edits.push({ s, e, text: d < 0 ? name : JSON.stringify(name) });
  }
  let start = 0, result = "";
  for (const { s, e, text } of edits) {
    result += source.slice(start, s) + text;
    start = e;
  }
  return result + source.slice(start);
}

function* elements(node, depth = 0) {
  if (depth > 160) throw Error("Page nesting limit");
  if (node.tagName) yield node;
  for (const child of (node.content || node).childNodes || []) yield* elements(child, depth + 1);
}

// The initial HTTP document contains the elements and templates on which
// the scripts expect to run. Never combine it with the already hydrated DOM.
export async function interactiveHTML(record, store, batch) {
  const { html, url, resources } = record;
  const doc = parse(html);
  const nodes = [...elements(doc)];
  if (nodes.length > 30000) return;
  const root = nodes[0], head = nodes.find(n => n.tagName === "head");
  const baseTag = nodes.find(n => n.tagName === "base" && attr(n, "href"));
  const base = baseTag ? new URL(attr(baseTag, "href"), url).href : url;
  if (!/^https?:/.test(base)) return;
  const scripts = nodes.filter(n => n.tagName === "script" && !/^(?:application\/(?:ld\+)?json|importmap|speculationrules)$/i.test(attr(n, "type") || ""));
  if (!scripts.length && !nodes.some(n => n.attrs.some(a => /^on\w+/.test(a.name)))) return;
  if (scripts.some(n => attr(n, "src") && attr(n, "nomodule") === undefined &&
      resources.get(absolute(attr(n, "src"), base))?.type !== "script")) return;

  const saved = Object.create(null), names = new Map(), imports = Object.create(null);
  let missing = 0;
  for (const [key, item] of resources) {
    if (item.type === "script") names.set(key, "ps-module-" + names.size);
    if (item.type === "json") saved[key] = { type: "json", text: item.body.toString() };
    if (["image", "font"].includes(item.type)) {
      try { saved[key] = { type: item.type, url: await store(item.body) }; }
      catch (e) { if (e.status !== 415) throw e; }
    }
  }
  const media = (src, baseURL) => {
    if (!src || src.startsWith("#") || /^(?:data|blob):/i.test(src)) return src;
    const resolved = URL.parse(src, baseURL);
    const hit = resolved && saved[resolved.href.split("#")[0]];
    if (hit?.type === "image" || hit?.type === "font") return hit.url + resolved.hash;
    missing++;
    return "data:,";
  };
  const css = (text, baseURL) => text.replace(cssURL, (_, a, b, c) =>
    'url("' + media(a ?? b ?? c, baseURL).replaceAll('"', "%22") + '")');
  const styles = new Set();
  function style(key) {
    if (saved[key]?.type === "style") return saved[key].url;
    const item = resources.get(key);
    if (item?.type !== "style" || styles.has(key)) return "";
    styles.add(key);
    const source = item.body.toString().replace(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?/gi, (_, path) =>
      '@import "' + (style(absolute(path, key)) || "data:,") + '"');
    const link = batch.style(css(source, key));
    saved[key] = { type: "style", url: link };
    return link;
  }
  await init;
  for (const [key, item] of resources) {
    if (item.type === "style") style(key);
    if (item.type !== "script") continue;
    let source = item.body.toString();
    if (/\b(?:import|export)\b/.test(source)) source = moduleSource(source, key, names);
    if (/\/_next\/static\/chunks\//.test(key) || /\b(?:TURBOPACK|webpackChunk_N_E)\b/.test(source))
      source = wrapScript(source);
    const link = batch.script(source);
    imports[names.get(key)] = link;
    saved[key] = { type: "script", url: link };
  }
  for (const node of nodes) {
    const tag = node.tagName;
    const content = node.childNodes[0];
    const drop = () => {
      const parent = node.parentNode;
      parent.childNodes.splice(parent.childNodes.indexOf(node), 1);
    };
    if (["iframe","frame","object","embed","base","meta","noscript"].includes(tag) &&
        !(tag === "meta" && attr(node,"name")?.toLowerCase() === "viewport")) {
      drop();
      continue;
    }
    node.attrs = node.attrs.filter(a => !/^(?:nonce|integrity|ping|target|action|formaction|srcdoc|srcset|autofocus|data-ps-src|data-.*(?:token|password|secret|cookie|credential|csrf))$/i.test(a.name));
    if (tag === "input" && /^(?:hidden|password|file)$/i.test(attr(node, "type"))) {
      drop();
      continue;
    }
    if (tag === "textarea") node.childNodes = [];
    if (tag === "input" && !/^(?:button|reset|submit|radio|checkbox|range|color)$/i.test(attr(node, "type")))
      node.attrs = node.attrs.filter(a => a.name !== "value");
    if (tag === "script") {
      const src = attr(node, "src");
      const type = attr(node, "type");
      if (type === "importmap" || type === "speculationrules" || attr(node,"nomodule") !== undefined) { drop(); continue; }
      if (src) {
        const ref = saved[absolute(src, base)];
        if (ref?.type !== "script") { drop(); continue; }
        set(node,"data-ps-src",src);
        set(node,"src",ref.url);
      } else if (content?.value && type === "module") content.value = moduleSource(content.value, base, names);
    } else if (tag === "link") {
      const href = nameOf(saved[absolute(attr(node,"href"),base)]);
      if (attr(node,"rel") !== "stylesheet" || !href) { drop(); continue; }
      set(node,"href",href);
    } else if (tag === "style" && content?.value) {
      content.value = css(content.value,base).replace(/<\/style/ig,"<\\/style");
    } else if (tag === "use" && attr(node, "href") && !attr(node,"href").startsWith("#")) {
      const [path, id] = attr(node,"href").split("#");
      const icon = resources.get(absolute(path,base));
      const data = icon && id && sprite(icon.body, new Set([id])).get(id);
      if (data) {
        node.nodeName = node.tagName = "image";
        set(node,"href",await store(data));
        if (!attr(node,"width")) set(node,"width","100%");
        if (!attr(node,"height")) set(node,"height","100%");
      } else { missing++; drop(); continue; }
    } else {
      for (const a of node.attrs) {
        if (a.name === "src" || a.name === "poster" || (tag === "image" && a.name === "href"))
          a.value = media(a.value, base);
        if (a.name === "href" && tag === "a" && !a.value.startsWith("#")) a.value = "#";
      }
    }
    if (attr(node, "style")) set(node, "style", css(attr(node,"style"),base));
  }
  const path = batch.base;
  const mediaRoot = new URL("../../resources/", path).href;
  const policy = "default-src 'none'; script-src 'unsafe-inline' " + path +
    "; style-src 'unsafe-inline' " + path + "; img-src data: blob: " + path + " " + mediaRoot +
    "; media-src " + mediaRoot +
    "; font-src data: " + path + "; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; worker-src 'none'";
  const prefix = parseFragment('<meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
    '<script type="importmap">' + JSON.stringify({ imports }) + '</script><script>' +
    replayScript(url, saved, baseTag ? base : null, mediaRoot) + '</script>');
  head.childNodes.unshift(...prefix.childNodes);
  root.attrs = root.attrs.filter(a => a.name !== "data-papersail-capture");
  root.attrs.unshift({ name: "data-papersail-capture", value: "1" });
  doc.childNodes = doc.childNodes.filter(n => n.nodeName !== "#comment");
  const output = serialize(doc);
  if (Buffer.byteLength(output) <= 12_000_000) return { html: output, missing, interactive: true };
}

async function openCapturedFrame(check, html, base) {
  const shell = new URL("preview", base).href;
  // Commit the sandbox before loading any modules. Otherwise Chromium may
  // request the first import before interception is active in the new frame.
  await check.route(shell, route => route.fulfill({
    contentType: "text/html",
    body: `<meta http-equiv="Content-Security-Policy" content="frame-src 'none'">
      <iframe sandbox="allow-scripts allow-forms" srcdoc="<!doctype html>"
        style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>`,
  }));
  await check.goto(shell);
  const frame = check.frames()[1];
  await frame.setContent(html);
  return frame;
}

// Try the actual saved shell with a fresh profile and no access to the source
// site. A broken boot or a redirect back to login should not replace a useful
// screen with a blank file. No business controls are exercised here.
export async function checkReplay(page, html, batch) {
  const original = await page.locator("body").innerText({ timeout: 1500 });
  // The surrounding dashboard text can match even when a chart's data or
  // drawing code is missing. Count chart surfaces, not transient hover layers.
  const charts = await page.locator("[_echarts_instance_]:visible").count();
  const words = original.trim().split(/\s+/).filter(word => word.length > 1);
  const samples = words.length <= 40 ? words : Array.from({length:40}, (_,i) => words[Math.floor(i * words.length / 40)]);
  const remote = page.context().browser();
  const context = await remote.newContext({
    viewport: page.viewportSize(), offline: true, serviceWorkers: "block", acceptDownloads: false,
  });
  try {
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", route => {
      const req = route.request();
      const asset = req.method() === "GET" && batch.read(req.url());
      return asset ? route.fulfill({...asset, headers:{"Access-Control-Allow-Origin":"*"}}) : route.abort();
    });
    const check = await context.newPage();
    check.setDefaultTimeout(3000);
    const frame = await openCapturedFrame(check, html, batch.base);
    await frame.waitForFunction(({ words, charts }) => {
      if (location.href !== "about:srcdoc" || document.readyState !== "complete") return false;
      if (charts) {
        const rendered = [...document.querySelectorAll("[_echarts_instance_]")].filter(container =>
          container.getClientRects().length && container.querySelector("canvas, svg"));
        if (rendered.length < charts) return false;
      }
      const text = document.body?.innerText || "";
      if (!words.length) return text.trim() || document.querySelector("img,canvas,svg,button,input");
      return words.filter(w => text.includes(w)).length >= words.length * 0.6;
    }, { words: samples, charts }, { polling: 100, timeout: 3000 });
    // Reuse the verified offline page. The outline must never rely on the
    // logged-in browser or require another browser launch during editing.
    const view = await frame.evaluate(describeView).catch(() => undefined);
    if (typeof view?.content === "string" && view.content.length <= 10000)
      return {content:view.content, truncated:!!view.truncated};
  } finally {
    await context.close();
  }
}
