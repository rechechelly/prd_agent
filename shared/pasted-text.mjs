import { parseDelimited } from "./delimited.mjs";

export const PASTE_ATTACHMENT_THRESHOLD = 8192;
// CSV and TSV already have their own attachment and import handling.
export const TEXT_ATTACHMENT_EXTENSIONS = [
  "html", "htm", "json", "md", "markdown", "py", "js", "mjs", "ts", "css",
  "txt", "xml", "yaml", "yml", "sql", "sh",
];

function delimitedExtension(sample) {
  const end = Math.max(sample.lastIndexOf("\n"), sample.lastIndexOf("\r"));
  if (end < 0) return;
  for (const [delimiter, ext] of [["\t", "tsv"], [",", "csv"]]) {
    if (!sample.includes(delimiter)) continue;
    const widths = [];
    try {
      parseDelimited(sample.slice(0, end), delimiter, row => widths.push(row.length));
    } catch {
      continue; // The sample may end inside a quoted field.
    }
    if (widths.length >= 3 && widths[0] > 1 && widths.every(n => n === widths[0])) return ext;
  }
}

function inferExtension(source) {
  const sample = source.slice(0, PASTE_ATTACHMENT_THRESHOLD).trimStart();
  if (/^<(?:!doctype\s+html|html|head|body|main|div|section|script|style|table)[\s>]/i.test(sample)) return "html";
  if (/^<\?xml\b/i.test(sample)) return "xml";
  if (/^(?:\{\s*"|\[\s*(?:[\["{\d-]|true\b|false\b|null\b))/.test(sample)) return "json";
  if (/^(?:#![^\n]*\bnode\b|(?:export\s+)?(?:(?:const|let|var)\s|(?:async\s+)?function\b)|import[ \t][^\n]*["']|console\.log\()/m.test(sample)) return "js";
  if (/^(?:#![^\n]*\bpython\d*\b|(?:async )?def\s+\w+\(|from\s+[.\w]+\s+import\s|import\s+\w+|print\()/m.test(sample)) return "py";
  if (/^#![^\n]*\b(?:bash|sh)\b/.test(sample)) return "sh";
  if (/^(?:#{1,6}\s|```|~~~|[-*+]\s|\|.+\|)/.test(sample)) return "md";
  return delimitedExtension(sample) || "txt";
}

function fenceExtension(language, source) {
  const name = language.toLowerCase();
  if (TEXT_ATTACHMENT_EXTENSIONS.includes(name) || name === "csv" || name === "tsv") return name;
  const aliases = { python: "py", javascript: "js", typescript: "ts", shell: "sh", bash: "sh", text: "txt" };
  return Object.hasOwn(aliases, name) ? aliases[name] : inferExtension(source);
}

// Only detach a single dominant block. Keep ambiguous pastes intact, including
// comments, embedded examples and prose surrounding several small code blocks.
function dominant(text, sourceLength) {
  return sourceLength >= text.length / 2 && text.length - sourceLength <= PASTE_ATTACHMENT_THRESHOLD;
}

function fencedBlock(text, start) {
  const opening = start[0], from = start.index + opening.length;
  const ends = /^ {0,3}(`{3,}|~{3,})[ \t]*$/gm;
  ends.lastIndex = from;
  for (let end; (end = ends.exec(text));) {
    if (!end[1].startsWith(start[1])) continue;
    if (!dominant(text, end.index - from)) return;
    const after = text.slice(ends.lastIndex);
    if (/^ {0,3}(?:`{3,}|~{3,})/m.test(after)) return;
    const source = text.slice(from, end.index);
    return { before: text.slice(0, start.index), opening, source, closing: end[0], after,
      ext: fenceExtension(start[2] || "", source) };
  }
}

function htmlBlock(text, start) {
  const before = text.slice(0, start.index);
  // Avoid splitting HTML strings embedded in scripts, JSON and Markdown.
  if (before.trim() && (!/[\s:：]$/.test(before) || /[<>{}`]/.test(before))) return;
  const ends = /<\/html\s*>/gi;
  ends.lastIndex = text.length - PASTE_ATTACHMENT_THRESHOLD;
  let to;
  while (ends.exec(text)) to = ends.lastIndex;
  if (!to || !dominant(text, to - start.index)) return;
  const after = text.slice(to);
  if (/^["'`<}]/.test(after.trimStart())) return;
  const from = before.trim() ? start.index : 0;
  if (!after.trim()) to = text.length;
  return { before: text.slice(0, from), source: text.slice(from, to), after: text.slice(to), ext: "html" };
}

export function splitPastedText(text) {
  if (text.length <= PASTE_ATTACHMENT_THRESHOLD) return null;
  const head = text.slice(0, PASTE_ATTACHMENT_THRESHOLD);
  const html = /<(?:!doctype\s+html|html)(?=[\s>])/i.exec(head);
  const fence = /^ {0,3}(`{3,}|~{3,})(?:[ \t]*([\w+.-]+))?[ \t]*(?:\r\n?|\n)/m.exec(head);
  const block = fence && (!html || fence.index < html.index)
    ? fencedBlock(text, fence)
    : html && htmlBlock(text, html);
  return block || { before: "", source: text, after: "", ext: inferExtension(text) };
}
