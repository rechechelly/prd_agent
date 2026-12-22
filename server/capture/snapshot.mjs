import { randomBytes } from "node:crypto";
import { parseFragment, serializeOuter } from "parse5";

// Runs in an isolated Chromium world. Build a fresh inert tree from a small set
// of display elements. Never serialize the live document, scripts or form values.
function collect(prefix) {
  const out = document.implementation.createHTMLDocument("");
  if (/^[a-z0-9-]{1,35}$/i.test(document.documentElement.lang)) out.documentElement.lang = document.documentElement.lang;
  out.head.innerHTML = '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
  const allowed = new Set(("a abbr address article aside b bdi bdo blockquote br button caption cite code col colgroup dd del details dialog div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img input ins kbd label legend li main mark menu nav ol optgroup option p pre progress q s section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr u ul wbr").split(" "));
  const shapes = new Set(("svg g defs symbol use path circle ellipse rect line polyline polygon title desc text tspan textPath clipPath mask pattern linearGradient radialGradient stop marker image").split(" "));
  const geometry = new Set(("viewBox preserveAspectRatio x y dx dy x1 x2 y1 y2 cx cy fx fy width height r rx ry d points pathLength transform gradientUnits gradientTransform patternUnits patternTransform clipPathUnits maskUnits maskContentUnits offset textLength startOffset markerWidth markerHeight markerUnits refX refY orient").split(" "));
  const svgNS = "http://www.w3.org/2000/svg";
  const assets = new Map(), rules = new Map(), fonts = new Set(), symbols = new Set();
  let chars = 0, count = 0, missing = 0;
  function budget(n) {
    chars += n;
    if (chars > 32_000_000) throw Error("capture-size");
  }
  function asset(src, symbol = "") {
    if (!src) return "data:,";
    const key = symbol ? src + "#" + symbol : src;
    if (assets.has(key)) return assets.get(key).token;
    if (assets.size >= 500) throw Error("capture-size");
    budget(key.length);
    const token = prefix + assets.size + "_";
    assets.set(key, { src, symbol, token });
    return token;
  }
  const fragment = /^#[\w.:-]+$/;
  const pageURL = document.URL.split("#")[0];
  function urls(value) {
    return value.replace(/url\("((?:[^"\\]|\\.)*)"\)/g, (_, url) => {
      if (url.startsWith(pageURL + "#")) url = url.slice(pageURL.length);
      return 'url("' + (fragment.test(url) ? url : asset(url)) + '")';
    });
  }

  const layout = {
    display: "", position: "static", zIndex: "auto", boxSizing: "content-box", overflow: "visible",
    margin: "0px", padding: "0px", borderRadius: "0px", boxShadow: "none", opacity: "1",
    verticalAlign: "baseline", objectFit: "fill", transform: "none", filter: "none", clipPath: "none",
    flex: "0 1 auto", flexFlow: "row nowrap", alignItems: "normal", alignSelf: "auto", gap: "normal",
    justifyContent: "normal", justifyItems: "normal", alignContent: "normal", order: "0",
    gridColumn: "auto", gridRow: "auto", float: "none", listStyleType: "disc",
    borderCollapse: "separate", tableLayout: "auto", textOverflow: "clip", appearance: "none",
  };
  const inherited = "color fontFamily fontSize fontStyle fontWeight lineHeight textAlign textTransform letterSpacing whiteSpace wordBreak overflowWrap direction visibility".split(" ");
  const paints = "fill fillRule fillOpacity stroke strokeWidth strokeOpacity strokeLinecap strokeLinejoin strokeDasharray strokeDashoffset stopColor stopOpacity textAnchor dominantBaseline".split(" ");
  function style(el, s, parent, svg, pseudo = false) {
    const decl = out.createElement("div").style;
    const map = !pseudo && el.computedStyleMap();
    for (const [key, value] of Object.entries(layout)) {
      if (s[key] !== value) decl[key] = s[key];
    }
    for (const key of inherited) {
      if (!parent || s[key] !== parent[key] || /^(button|input|select|textarea|h[1-6]|a|th)$/.test(el.localName))
        decl[key] = s[key];
    }
    if (svg) for (const key of paints) {
      if (s[key] !== parent?.[key] || el.hasAttribute(key)) decl[key] = s[key];
    }
    // Keep auto margins and percentages responsive when the editor or share view changes width.
    if (map && s.margin !== "0px") decl.margin = map.get("margin")?.toString() || s.margin;
    for (const key of ["width", "height", "min-width", "max-width", "min-height", "max-height", "grid-template-columns", "grid-template-rows"]) {
      const v = map ? map.get(key)?.toString() : s[key];
      if (v && !["auto", "none"].includes(v)) decl.setProperty(key, v);
    }
    if (s.position !== "static") decl.inset = map && map.get("inset")?.toString() || s.inset;
    if (s.backgroundImage !== "none") decl.background = s.background;
    else if (s.backgroundColor !== "rgba(0, 0, 0, 0)") decl.backgroundColor = s.backgroundColor;
    if (s.maskImage !== "none") decl.mask = s.mask;
    if (s.borderStyle !== "none") {
      for (const side of ["Top", "Right", "Bottom", "Left"])
        decl["border" + side] = s["border" + side];
    }
    if (s.textDecorationLine !== "none") decl.textDecoration = s.textDecoration;
    if (s.textShadow !== "none") decl.textShadow = s.textShadow;
    if (s.display.includes("table")) decl.borderSpacing = s.borderSpacing;
    if (pseudo) decl.content = s.content;
    return urls(decl.cssText);
  }
  function copy(node, target, parent, depth) {
    if (++count > 30_000 || depth > 160) throw Error("capture-size");
    if (node.nodeType === Node.TEXT_NODE) {
      budget(node.length);
      target.append(node.data);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.localName, svg = node.namespaceURI === svgNS;
    if (svg ? !shapes.has(tag) : /^(script|style|noscript|template|iframe|frame|object|embed|meta|link|base|head|title|source|track|audio)$/.test(tag)) return;
    const s = getComputedStyle(node);
    if (!svg && (s.display === "none" || (tag === "input" && node.type === "hidden"))) return;
    const sprite = tag === "use" && (node.href?.baseVal || "");
    const external = sprite && !fragment.test(sprite) && new URL(sprite, document.baseURI).href;
    const local = external && external.startsWith(pageURL + "#");
    const name = ["video", "canvas"].includes(tag) ? "img" : allowed.has(tag) ? tag : "div";
    const el = tag === "body" ? out.body : svg ? out.createElementNS(svgNS, external && !local ? "image" : tag) : out.createElement(name);
    if (tag !== "body") target.append(el);
    // The native top layer disappears when HTML is reopened without scripts.
    // Recreate its backdrop so a saved modal still looks open.
    if (tag === "dialog" && node.matches(":modal")) {
      const backdrop = out.createElement("div");
      const ps = getComputedStyle(node, "::backdrop");
      backdrop.setAttribute("aria-hidden", "true");
      Object.assign(backdrop.style, {
        position: "fixed", inset: "0", zIndex: "2147483646",
        background: urls(ps.background), backdropFilter: urls(ps.backdropFilter), opacity: ps.opacity,
      });
      el.before(backdrop);
      el.style.zIndex = "2147483647";
    }
    if (node.id && /^[\w.:-]{1,128}$/.test(node.id)) el.id = node.id;
    if (svg) {
      for (const attr of node.attributes) if (geometry.has(attr.name)) el.setAttribute(attr.name, attr.value);
      if (sprite && (!external || local)) {
        const ref = local ? new URL(external).hash : sprite;
        symbols.add(ref.slice(1));
        el.setAttribute("href", ref);
      }
      if (external && !local) {
        const [src, id] = external.split("#");
        el.setAttribute("href", asset(src, id));
        if (!el.hasAttribute("width")) el.setAttribute("width", "100%");
        if (!el.hasAttribute("height")) el.setAttribute("height", "100%");
      }
      if (tag === "image" && node.href.baseVal) el.setAttribute("href", asset(new URL(node.href.baseVal, document.baseURI).href));
    } else {
      for (const attr of ["colspan", "rowspan", "open", "alt", "placeholder", "disabled", "aria-label"])
        if (node.hasAttribute(attr)) el.setAttribute(attr, node.getAttribute(attr));
      if (tag === "input") {
        el.type = ["radio", "checkbox", "range", "color", "search", "number", "date"].includes(node.type) ? node.type : "text";
        if (node.checked) el.setAttribute("checked", "");
      }
      if (tag === "option" && node.selected) el.setAttribute("selected", "");
      if (name === "img") {
        let src = tag === "video" ? node.poster : node.currentSrc || node.src;
        if (tag === "canvas" || src?.startsWith("blob:")) {
          try {
            const canvas = tag === "canvas" ? node : out.createElement("canvas");
            if (canvas !== node) {
              if (node.naturalWidth * node.naturalHeight > 4_000_000) throw Error();
              canvas.width = node.naturalWidth;
              canvas.height = node.naturalHeight;
              canvas.getContext("2d").drawImage(node, 0, 0);
            }
            if (canvas.width * canvas.height > 4_000_000) throw Error();
            src = canvas.toDataURL();
          } catch { missing++; src = ""; }
        }
        if (src) el.setAttribute("src", asset(src));
      }
    }
    const css = style(node, s, parent, svg);
    let extra = "";
    if (!svg) for (const part of ["::before", "::after"]) {
      const ps = getComputedStyle(node, part);
      if (ps.content && !["normal", "none"].includes(ps.content))
        extra += "&" + part + "{" + style(node, ps, s, false, true) + "}";
    }
    const rule = css + extra;
    if (!rules.has(rule)) {
      budget(rule.length);
      const className = "c" + rules.size;
      rules.set(rule, { className, text: "." + className + "{" + css + "}" + extra.replaceAll("&::", "." + className + "::") });
    }
    el.setAttribute("class", rules.get(rule).className);
    for (const attr of el.attributes) budget(attr.value.length);
    if (tag !== "textarea" && tag !== "canvas" && !node.isContentEditable)
      for (const child of (node.shadowRoot || node).childNodes) copy(child, el, s, depth + 1);
  }

  const root = getComputedStyle(document.documentElement);
  out.documentElement.style.cssText = style(document.documentElement, root, null, false);
  copy(document.body, out.body, root, 0);
  for (const id of symbols) {
    if (out.getElementById(id)) continue;
    const source = document.getElementById(id);
    if (source?.namespaceURI !== svgNS) continue;
    const defs = out.createElementNS(svgNS, "svg");
    defs.setAttribute("style", "display:none");
    out.body.prepend(defs);
    copy(source, defs, getComputedStyle(source.parentElement), 0);
  }
  const loaded = new Set([...document.fonts].filter(f => f.status === "loaded").map(f => f.family));
  function faces(sheet) {
    let list;
    try { list = sheet.cssRules; } catch { return; }
    for (const rule of list) {
      if (rule instanceof CSSFontFaceRule) {
        const font = rule.style;
        if (!loaded.has(font.fontFamily)) continue;
        const match = font.src.match(/url\("([^"]+)"\)/);
        if (!match) continue;
        const src = asset(new URL(match[1], sheet.href || document.baseURI).href);
        fonts.add('@font-face{font-family:' + font.fontFamily + ';font-weight:' + (font.fontWeight || "normal") +
          ';font-style:' + (font.fontStyle || "normal") + ';src:url("' + src + '")}');
      }
    }
  }
  if (loaded.size) for (const sheet of document.styleSheets) faces(sheet);
  const sheet = out.createElement("style");
  // Remove UA spacing skipped when the original's computed value is zero.
  sheet.textContent = ["*{margin:0;padding:0;border:0;appearance:none}", ...fonts, ...[...rules.values()].map(r => r.text)]
    .join("\n").replaceAll("<", "\\3c ");
  out.head.append(sheet);
  return { html: "<!doctype html>\n" + out.documentElement.outerHTML, assets: [...assets.values()], missing };
}

function invalidSize() {
  throw Object.assign(Error("网页过大，无法保存"), { status: 413 });
}

async function extract(page, prefix) {
  const session = await page.context().newCDPSession(page);
  try {
    const { frameTree } = await session.send("Page.getFrameTree");
    const { executionContextId } = await session.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id });
    const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
      contextId: executionContextId, expression: '(' + collect + ')("' + prefix + '")',
      returnByValue: true, timeout: 10_000,
    });
    if (exceptionDetails?.exception?.description?.includes("capture-size")) invalidSize();
    if (!result.value) throw Object.assign(Error("网页捕获失败，请重试"), { status: 422 });
    return result.value;
  } finally {
    await session.detach().catch(() => {});
  }
}

// A sandboxed srcdoc cannot resolve an external <use> sprite across origins.
// Extract only the referenced symbol and serve it as a standalone SVG image.
export function sprite(bytes, ids) {
  const icons = new Map();
  if (bytes.length > 2_000_000) return icons;
  const stack = [parseFragment(bytes.toString("utf8"))];
  while (stack.length) {
    const node = stack.pop();
    const id = node.tagName === "symbol" && node.attrs.find(a => a.name === "id")?.value;
    if (id && ids.has(id)) {
      node.tagName = node.nodeName = "svg";
      if (!node.attrs.some(a => a.name === "xmlns"))
        node.attrs.push({ name: "xmlns", value: "http://www.w3.org/2000/svg" });
      icons.set(id, Buffer.from(serializeOuter(node)));
      continue;
    }
    for (const child of node.childNodes || []) stack.push(child);
  }
  return icons;
}

async function readAsset(src, response) {
  if (src.startsWith("data:")) {
    const comma = src.indexOf(",");
    if (comma < 0) return;
    const type = src.slice(5, comma), encoded = src.slice(comma + 1);
    return { mime: type.split(";")[0], bytes: /;base64$/i.test(type)
      ? Buffer.from(encoded, "base64") : Buffer.from(decodeURIComponent(encoded.replace(/%(?![a-f0-9]{2})/ig, "%25"))) };
  }
  if (!response) return;
  const headers = response.headers();
  if (+headers["content-length"] > 10 * 1024 * 1024) invalidSize();
  return { mime: headers["content-type"] || "", bytes: await response.body() };
}

export function trackCapture(context) {
  // Keep response handles for one navigation per frame. Body bytes are read
  // only at save, and never refetched by URL with a separate network client.
  const frames = new WeakMap();
  context.on("response", response => {
    const request = response.request();
    let frame;
    try { frame = request.frame(); } catch { return; } // Service workers and early navigations may have no frame.
    if (frame.parentFrame()) return;
    if (request.isNavigationRequest()) frames.delete(frame);
    if (!response.ok() || (!["image", "font"].includes(request.resourceType()) &&
      !/^image\/svg\+xml\b/i.test(response.headers()["content-type"] || ""))) return;
    if (!frames.has(frame)) frames.set(frame, new Map());
    const resources = frames.get(frame);
    for (let r = request; r; r = r.redirectedFrom()) {
      if (resources.size >= 1024) resources.delete(resources.keys().next().value);
      resources.set(r.url().split("#")[0], response);
    }
  });

  return async (page, store) => {
    const prefix = "_ps" + randomBytes(12).toString("hex") + "_";
    const snapshot = await extract(page, prefix);
    if (Buffer.byteLength(snapshot.html) > 12_000_000) invalidSize();
    const resources = frames.get(page.mainFrame());
    const urls = new Map();
    const deadline = Date.now() + 15_000;
    let missing = snapshot.missing;
    async function persist(token, bytes, mime) {
      let url;
      try {
        if (bytes?.length) url = await store(bytes, mime);
      } catch (error) {
        if (error.status !== 415) throw error;
      }
      if (!url) missing++;
      urls.set(token, url || "data:,");
    }
    for (const { src, token, symbol } of snapshot.assets) {
      if (urls.has(token)) continue;
      let timer, asset;
      try {
        asset = Date.now() < deadline && await Promise.race([
          readAsset(src, resources?.get(src.split("#")[0])),
          new Promise(resolve => { timer = setTimeout(resolve, Math.min(2000, deadline - Date.now())); }),
        ]);
      } catch (error) {
        if (error.status === 413) throw error;
      } finally {
        clearTimeout(timer);
      }
      if (symbol) {
        // A page often references dozens of icons in one external SVG.
        // Read and parse it once, and persist only the referenced shapes.
        const group = snapshot.assets.filter(a => a.src === src && a.symbol);
        const icons = asset?.bytes?.length ? sprite(asset.bytes, new Set(group.map(a => a.symbol))) : new Map();
        for (const item of group) await persist(item.token, icons.get(item.symbol), "image/svg+xml");
      } else await persist(token, asset?.bytes, asset?.mime);
    }
    const html = snapshot.html.replace(new RegExp(prefix + "\\d+_", "g"), token => urls.get(token));
    if (Buffer.byteLength(html) > 12_000_000) invalidSize();
    return { html, missing };
  };
}
