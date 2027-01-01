import { randomUUID } from "node:crypto";
import { parseFragment } from "parse5";
import { decodeInlineImage } from "./image-files.mjs";

// Only rewrite actual media values. Never reserialize a page or change examples
// in its text, comments, dynamic SVG generators or unrelated attributes.
const dataUrl = /data:image\/(?:png|jpe?g|webp|gif|svg\+xml)(?:;charset=[\w-]+)?;base64,[a-z0-9+/=]+|data:image\/svg\+xml(?:;charset=[\w-]+)?,[^"\n]*/gi;
export function replaceInlineImages(html, store) {
  if (!html || !/data:image\//i.test(html)) return html;
  // parse5 builds strings one character at a time. Hide large binary runs
  // during parsing, then restore any that occur in prose or comments.
  const marker = randomUUID().replaceAll("-", "");
  const sources = [];
  html = html.replace(/(data:image\/[\w.+-]+(?:;charset=[\w-]+)?;base64,)([a-z0-9+/=]{512,})/gi,
    (_, header, data) => header + marker + (sources.push(data) - 1));
  const token = new RegExp(marker + "(\\d+)", "g");
  const expand = value => sources.length ? value.replace(token, (_, i) => sources[i]) : value;
  const stack = parseFragment(html, {sourceCodeLocationInfo:true}).childNodes;
  const edits = [];
  function replace(value, start) {
    const bytes = decodeInlineImage(expand(value));
    if (!bytes) return;
    const url = store(bytes);
    edits.push({start, end:start + value.length, url});
  }
  function scan(start, end, kind) {
    const raw = html.slice(start, end);
    if (!/data:image\//i.test(raw)) return;
    for (const match of raw.matchAll(dataUrl)) {
      const at = match.index;
      const before = raw.slice(Math.max(at - 80, 0), at);
      if (kind === "style" && !/url\(\s*["']?\s*$/i.test(before)) continue;
      if (kind === "script" && !/["'`]$/.test(before)) continue;
      let value = match[0];
      if (/^data:image\/svg\+xml(?:;charset=[\w-]+)?,/i.test(value)) {
        const stop = /["'`]$/.test(before) ? before.at(-1) : /url\(\s*$/i.test(before) ? ")" : " ";
        value = value.split(stop, 1)[0];
      }
      if (kind === "script" && (raw[at + value.length] !== before.at(-1) ||
          /^\s*\+/.test(raw.slice(at + value.length + 1, at + value.length + 80)))) continue;
      replace(value, start + at);
    }
  }
  while (stack.length) {
    const node = stack.pop();
    if (node.childNodes) for (const child of node.childNodes) stack.push(child);
    if (node.content) stack.push(node.content);
    const loc = node.sourceCodeLocation;
    if (!loc) continue;
    if (node.nodeName === "#text" && ["style","script"].includes(node.parentNode?.tagName))
      scan(loc.startOffset, loc.endOffset, node.parentNode.tagName);
    for (const [name, attr] of Object.entries(loc.attrs || {})) {
      if (name === "style" || name === "srcset") scan(attr.startOffset, attr.endOffset, name);
      else if (["src","poster","href","xlink:href","data-src","background"].includes(name)) {
        const raw = html.slice(attr.startOffset, attr.endOffset);
        const start = /^[^=]+=\s*["']?\s*/.exec(raw)?.[0].length;
        if (!start) continue;
        const value = raw.slice(start).replace(/["']$/, "").trimEnd();
        if (/^data:image\//i.test(value)) replace(value, attr.startOffset + start);
      }
    }
  }
  let offset = 0;
  const chunks = [];
  for (const {start, end, url} of edits.sort((a,b) => a.start - b.start)) {
    chunks.push(html.slice(offset, start), url);
    offset = end;
  }
  return expand(chunks.join("") + html.slice(offset));
}
