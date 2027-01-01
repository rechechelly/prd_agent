import { parse } from "parse5";

export function isCapture(html) {
  return /^\s*(?:<!doctype\s+html\b[^>]*>\s*)?<html\b[^>]*\sdata-papersail-capture=["']1["']/i.test(html);
}

export const captureHint = "This file replays a captured page. Generated controls may be absent from the source. Preserve replay scripts and use scoped CSS or an idempotent DOM adjustment for dynamic UI.";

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
