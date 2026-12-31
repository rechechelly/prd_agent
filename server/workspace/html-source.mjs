import { parse } from "parse5";
import { textEditOperations } from "../../shared/online-file-edit.mjs";

export function isCapture(html) {
  return /^\s*(?:<!doctype\s+html\b[^>]*>\s*)?<html\b[^>]*\sdata-papersail-capture=["']1["']/i.test(html);
}

export const captureHint = "The saved source replays the page. For generated controls or labels in the preview, use edit_online_html with the same id and base_version and JS in on_render. Preserve the original element and change its label. Source search cannot locate generated markup.";

// Resolve an existing control by its visible label, even if the saved page
// only contains the replay loader. A suggestion never selects or edits a node.
export function previewControl(view, question) {
  const pending = [parse(view)], ids = new Set(), matches = new Map();
  const text = node => node.value ?? (node.childNodes ?? []).map(text).join("");
  while (pending.length) {
    const node = pending.pop();
    pending.push(...(node.childNodes ?? []));
    const id = node.attrs?.find(a => a.name === "id")?.value;
    if (id) {
      if (ids.has(id)) return;
      ids.add(id);
    }
    if (!/^(button|a|label|th)$/.test(node.tagName)) continue;
    const label = text(node).trim().replace(/\s+/g, " ");
    if (label.length < 2 || label.length > 64 || !question.includes(label)) continue;
    matches.set(label, matches.has(label) ? null : id);
  }
  if (matches.size === 1) {
    const [id] = matches.values();
    if (id && /^[a-zA-Z][\w-]{0,79}$/.test(id)) return id;
  }
}

// A title and a single action often fill a whole toolbar using space-between.
// Adding a third child would strand one button in the middle. Only group a
// newly adjacent pair for a request to place actions beside each other.
export function adjacentButtonStyle(view, script) {
  if (!view?.includes("space-between") ||
      !/(?:createElement\s*\(\s*['"]button|<button\b|\.cloneNode\s*\()/i.test(script)) return "";
  const pending = [parse(view)];
  while (pending.length) {
    const node = pending.pop();
    const children = node.childNodes?.filter(n => n.tagName) ?? [];
    pending.push(...children);
    const [title, button] = children;
    if (children.length !== 2 || !/^h[1-6]$/.test(title.tagName) || button.tagName !== "button") continue;
    const style = node.attrs?.find(a => a.name === "style")?.value ?? "";
    const id = button.attrs.find(a => a.name === "id")?.value;
    if (!/display:\s*flex\b/.test(style) || !/justify-content:\s*space-between/.test(style) ||
        /flex-direction:\s*(?:column|row-reverse)/.test(style) ||
        !id || !/^[a-zA-Z][\w-]*$/.test(id) || !script.includes(id)) continue;
    // Only matches the exact three-child structure, on either side of the
    // original action. Keep specificity low so explicit styles take priority.
    const prefix = title.tagName + ":first-child + button";
    return "button:where(" + prefix + "#" + id + ":has(+ button:last-child), " +
      prefix + ":has(+ button#" + id + ":last-child)) { margin-inline-start: auto; }";
  }
  return "";
}

// A miss often differs by one wrapper or a neighbouring option. Return a
// small exact excerpt for a unique label, never apply a fuzzy replacement.
export function missingHtmlText(html, oldText, item) {
  const message = "No source match for replacement " + (item + 1) + ". Nothing applied. ";
  if (isCapture(html)) return message + captureHint;
  const fragment = oldText.slice(0, 1024);
  const elements = fragment.match(/<([a-z][\w-]*)\b[^<>]*>[^<>]{1,100}<\/\1>/gi) ?? [];
  const labels = fragment.split(/<[^<>]*>/).map(s => s.trim())
    .filter(s => s.length >= 2 && s.length <= 100 && !/[<>]/.test(s));
  const anchors = [...elements.filter(s => s.length <= 160), ...labels.sort((a,b) => b.length - a.length)];
  for (const label of anchors.slice(0, 3)) {
    const at = html.indexOf(label);
    if (at !== -1 && html.indexOf(label, at + 1) === -1)
      return message + "Retry using exact source near the unique label: " +
        JSON.stringify(html.slice(Math.max(0, at - 110), at + label.length + 110));
  }
  return message + "Locate exact source with grep_online_html and retry.";
}

// Locate labels shared by the request and the page. Prefer distinctive labels
// such as a section title over a button repeated in every row. This is a
// read-only hint: never use a ranked match as a write position.
function requestedLabels(html, start, question) {
  const query = question.slice(0, 2048).replace(/\s+/g, " ").toLowerCase();
  if (!query) return [];
  const labels = new Map();
  const pattern = />([^<>]{2,90})(?=<)|(?:placeholder|aria-label|title)=["']([^"'<>]{2,90})["']/gi;
  pattern.lastIndex = start;
  let match, inspected = 0;
  while (inspected++ < 30000 && (match = pattern.exec(html))) {
    const text = (match[1] || match[2]).trim().replace(/\s+/g, " ").toLowerCase();
    if (text.length < 2 || !query.includes(text)) continue;
    const item = labels.get(text);
    if (item) item.count++;
    else if (labels.size < 64) labels.set(text, { at:match.index, count:1, size:text.length });
  }
  return [...labels.values()].sort((a,b) => a.count - b.count || b.size - a.size);
}

// Keep literal, non-overlapping source windows and the UTF-16 offsets they
// came from. Leave the capture bootstrap and its resource maps out entirely.
export function htmlSummary(html, question = "") {
  const length = html.length, captured = isCapture(html);
  if (!captured && length <= 6200) return { length, content:html, truncated:false };
  const boundary = /<\/head>\s*(?=<body\b)/i.exec(html);
  const body = boundary ? boundary.index + boundary[0].length : html.search(/<body\b/i);
  const start = body > 0 ? body : 0;
  const excerpts = [];
  const add = (offset, end) => {
    const last = excerpts.at(-1);
    if (last && last.offset + last.content.length >= offset) {
      last.content += html.slice(last.offset + last.content.length, end);
    } else if (end > offset) excerpts.push({ offset, content:html.slice(offset, end) });
  };
  const head = captured ? 0 : Math.min(start, 1400);
  add(0, head);
  const room = 6200 - head;
  if (length - start <= room) add(start, length);
  else {
    const middle = [];
    if (!captured && question) {
      for (const {at} of requestedLabels(html, start, question)) {
        if (at < start + 1150 || at >= length - 850 || middle.some(pos => Math.abs(pos - at) < 600)) continue;
        middle.push(at);
        if (middle.length === 3) break;
      }
    }
    const tail = middle.length ? 1100 : 2000;
    const windows = [[start, start + room - tail - middle.length * 740],
      ...middle.map(at => [at - 260, at + 480]), [length - tail, length]];
    for (const [from,to] of windows.sort((a,b) => a[0] - b[0])) add(from, to);
  }
  if (captured) return { length, captured:true, omitted_head:start, body:excerpts,
    body_truncated:length - start > room, edit_hint:captureHint };
  return { length, excerpts, body_complete:body >= 0 && length - start <= room,
    truncated:head < start || length - start > room };
}

// Like a contextual patch, require the exact old text at the original
// position. Offsets only disambiguate identical matches in a known revision.
export function htmlReplacements(id, body, list, version) {
  const edits = textEditOperations(list.map(({offset, ...pair}) => pair));
  return edits.map((edit, index) => {
    const {offset} = list[index];
    if (offset === undefined) return edit;
    if (!version || !Number.isSafeInteger(offset) || offset < 0 || !edit.oldText || !body.startsWith(edit.oldText, offset))
      throw Error("Nothing applied. Replacement " + (index + 1) +
        " requires base_version and exact old_text at the UTF-16 offset from grep_online_html.");
    return {range:{fileId:id, from:offset, to:offset + edit.oldText.length}, content:edit.content};
  });
}

// Never use a substring inside a script, template or comment as the insertion
// point. A normal terminal body tag can be handled without parsing a big file.
function appendHtmlEdit(fileId, html, content) {
  if (!content.trim()) throw Error("HTML append needs a non-empty fragment.");
  const end = /<\/body\s*>\s*(?:<\/html\s*>)?\s*$/i.exec(html);
  let from = end?.index;
  if (from === undefined) {
    const root = parse(html, {sourceCodeLocationInfo:true}).childNodes.find(n => n.tagName === "html");
    const body = root.childNodes.find(n => n.tagName === "body");
    from = body?.sourceCodeLocation?.endTag?.startOffset ?? root.sourceCodeLocation?.endTag?.startOffset ?? html.length;
  }
  return {range:{fileId,from,to:from}, content};
}

// The prototype remains plain HTML/CSS/JS. Keep a single observer across
// successive changes, and suspend it while applying our own DOM updates.
const renderStart = `<script data-papersail-render>
(() => {
  const observer = new MutationObserver(apply);
  function apply() {
    observer.disconnect();
    try {
`;
const renderEnd = `    } finally {
      observer.observe(document.body, {subtree:true, childList:true, characterData:true});
    }
  }
  apply();
})();
</script>`;

// The DOM no longer shows how an earlier prototype change was implemented.
// Include the most recent literal additions so follow-ups can patch them.
export function prototypeSource(html) {
  const snippets = [];
  for (const [open, close] of [["<style data-papersail-css>", "</style>"], [renderStart, renderEnd]]) {
    const start = html.lastIndexOf(open);
    if (start < 0) continue;
    const end = html.indexOf(close, start + open.length);
    if (end < 0) continue;
    snippets.push(html.slice(Math.max(start + open.length, end - 800), end).trim());
  }
  return snippets.join("\n");
}

export function htmlAdditions(fileId, html, {css, on_render, fragment}) {
  if (/<\/?style\b/i.test(css) || /<\/?script\b/i.test(on_render))
    throw Error("Pass raw CSS and JavaScript without style or script tags.");
  const edits = [];
  const style = css?.trim() ? "<style data-papersail-css>\n" + css + "\n</style>\n" : "";
  const code = on_render?.trim() ? "      (() => {\n" + on_render + "\n      })();\n" : "";
  let content = fragment || "";
  if (style && !html.includes(style)) content += "\n" + style;
  if (code) {
    const start = html.indexOf(renderStart);
    const from = html.indexOf(renderEnd, start);
    if (start < 0 || from < 0) content += "\n" + renderStart + code + renderEnd;
    else if (!html.slice(start, from).includes(code))
      edits.push({range:{fileId,from,to:from}, content:code});
  }
  if (content) edits.push(appendHtmlEdit(fileId, html, content));
  return edits;
}
