// Earlier captures only permitted their own batch of images. Extend that
// generated directive at render time, leaving saved source and scripts intact.
export function withCaptureMedia(html, mediaRoot) {
  if (!html.includes("data-papersail-capture") || !html.includes(mediaRoot)) return html;
  const captures = new URL("../web-captures/", mediaRoot).href;
  return html.replace(/; img-src data: blob: ([^;"\s]+\/api\/web-captures\/\d{4}-\d\d-\d\d-[a-f0-9]{48}\/); font-src data: /,
    (all, path) => path.startsWith(captures)
      ? "; img-src data: blob: " + path + " " + mediaRoot + "; media-src " + mediaRoot + "; font-src data: "
      : all);
}

// A prototype can build the UI from inline data without being a web capture.
// Plain HTML (including a click handler on a static button) stays source-first.
export function buildsPageAtRuntime(html) {
  return /<script\b/i.test(html) && /\.(?:innerHTML|outerHTML)\s*\+?=(?!=)|\.(?:insertAdjacentHTML|createRoot|replaceChildren)\s*\(|<script data-papersail-render>/i.test(html);
}

// Self-contained for the open sandboxed preview and for an explicit offline DOM read.
// Exclude scripts, input values and editable content. The result is untrusted page data.
export async function describeView({selector, wait} = {}) {
  const root = document.body;
  if (!root) return { missing:true };
  const loading = () => {
    const main = root.querySelector('main,[role="main"]') || root;
    const text = main.innerText.trim();
    return !text && !main.querySelector("input,button,select,canvas,img") ||
      main.matches('[aria-busy="true"]') || /(?:加载中|loading)[.。…\s]*$/i.test(text);
  };
  if (!wait && (document.readyState !== "complete" || loading())) return {missing:true};
  if (wait) await new Promise(resolve => {
    let quiet;
    const observer = new MutationObserver(settled);
    const deadline = setTimeout(finish, 2000);
    function finish() {
      observer.disconnect();
      clearTimeout(quiet);
      clearTimeout(deadline);
      resolve();
    }
    function settled() {
      clearTimeout(quiet);
      if (!loading()) quiet = setTimeout(finish, 250);
    }
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    settled();
  });
  const space = text => text.replace(/\s+/g, " ").trim();
  const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const budget = selector ? 6200 : 3900;
  const buttons = new Set();
  let seenDialog = false;
  let left = budget, remaining = 5000, compact = false, sampled = false;
  function tree(node, depth = 0) {
    if (left <= 0 || --remaining <= 0 || depth > 60) { sampled = true; return ""; }
    if (node.nodeType === 3) {
      const raw = space(node.data.slice(0, 500));
      if (raw.length > 140 || node.data.length > 500) sampled = true;
      const text = escape(raw.slice(0, 140));
      left -= text.length;
      return text;
    }
    if (node.nodeType !== 1 || node.matches("script,style,noscript,link,meta,svg,template,iframe,input[type=hidden],input[type=password],input[type=file],[hidden]"))
      return "";
    const computed = getComputedStyle(node);
    if (!node.matches("option,dialog") && (computed.display === "none" || computed.visibility === "hidden")) return "";
    const tag = node.localName;
    if (compact && node.matches("td,th") && !node.querySelector("textarea,input,[contenteditable]")) {
      const cell = "<" + tag + ">" + escape(space(node.innerText).slice(0,64)) + "</" + tag + ">";
      left -= cell.length;
      return cell;
    }
    let open = "<" + tag;
    for (const name of ["id","role","type","name","placeholder","aria-label","aria-selected","alt"]) {
      const value = node.getAttribute(name);
      if (value && value.length <= 80) open += " " + name + '="' + escape(value) + '"';
    }
    const classes = [...node.classList].filter(s => /^[a-zA-Z][\w-]{1,30}$/.test(s)).slice(0, 3);
    if (classes.length && (!compact || !node.matches("div,span"))) open += ' class="' + classes.join(" ") + '"';
    if (!compact) {
      let css = node.style.length <= 6 && !/url\(/i.test(node.style.cssText) ? node.style.cssText.slice(0,120) : "";
      if (computed.display === "flex" && computed.justifyContent === "space-between" && !css.includes("space-between")) {
        css += (css ? ";" : "") + "display:flex;justify-content:space-between";
        if (computed.columnGap !== "normal") css += ";column-gap:" + computed.columnGap;
      }
      // Show the look of a few existing components without copying a UI
      // framework's stylesheet. Only take scalar properties, never asset URLs.
      const dialog = !seenDialog && node.matches('dialog,[role="dialog"]');
      const button = buttons.size < 2 && node.matches('button:not([role="tab"]),[role="button"]');
      if (button || dialog) {
        const style = ["color","background-color","padding","border-radius","font-size","border"]
          .map(key => key + ":" + computed.getPropertyValue(key)).join(";");
        if (dialog || !buttons.has(style)) {
          if (dialog) seenDialog = true;
          else buttons.add(style);
          css = css ? css + ";" + style : style;
        }
      }
      if (css) open += ' style="' + escape(css) + '"';
    }
    open += ">";
    if (["input","img","hr","br","source","track","wbr","col","area","embed"].includes(tag)) { left -= open.length; return open; }
    const close = "</" + tag + ">";
    left -= open.length + close.length;
    if (tag === "textarea" || node.isContentEditable) return open + close;
    let body = "";
    // Keep small tables intact. For large ones, leave room for sibling
    // tables and controls instead of returning hundreds of identical rows.
    const keep = tag === "tbody" && node.rows
      ? compact ? 1 : node.rows.length <= 8 ? node.rows.length : selector ? 6 : 3
      : Infinity;
    if (tag === "tbody" && node.rows.length && !compact && !selector) {
      const head = node.closest("table")?.tHead;
      const cells = head?.rows.length === 1 && head.rows[0].cells;
      if (cells && cells.length <= 12 && cells.length === node.rows[0].cells.length &&
          Array.from(cells).every(c => c.colSpan === 1 && !c.querySelector("input,textarea,[contenteditable]"))) {
        const columns = Array.from(cells, c =>
          c.cellIndex + "=" + escape(space(c.innerText).slice(0, 24)).replaceAll("--", " ")).join(", ");
        body = "<!-- row.cells indexes: " + columns + " -->";
        left -= body.length;
      }
    }
    let rows = 0;
    for (const child of node.childNodes) {
      if (child.nodeName === "TR" && ++rows > keep) {
        sampled = true;
        const note = "<!-- " + (rows - 1) + " of " + node.rows.length + " rows shown -->";
        body += note;
        left -= note.length;
        break;
      }
      body += tree(child, depth + 1);
      if (left <= 0 || remaining <= 0) break;
    }
    if (!body && !node.matches("button,a,td,th,canvas,select,[role]")) return "";
    return open + body + close;
  }
  let target;
  try { target = !selector || root.matches(selector) ? root : root.querySelector(selector); } catch {}
  if (!target) return { missing:true };
  let content = tree(target);
  // Prioritize spanning the whole page over repeated rows and framework wrappers.
  if (left <= 0 || remaining <= 0) {
    compact = true;
    sampled = true;
    left = budget;
    remaining = 5000;
    // Very long sidebars can consume the entire budget before the page title.
    const main = !selector && root.querySelector('main,[role="main"]');
    content = tree(main || target);
  }
  return { content, truncated: left <= 0 || remaining <= 0 || sampled };
}
