import { parse, serializeOuter } from "parse5";
import { Script } from "node:vm";
import { tableGrid } from "../agent/table-structure.mjs";
import { formulaAudit, recalculateCells, tableEntries } from "../agent/cell-content.mjs";
import { withDocumentOperations } from "./document-import.mjs";
import { checkOnlineFileSize } from "./online-files.mjs";
import { imagePrefix, imageUrlPattern } from "../attachments/image-store.mjs";
import { isStoredVideo } from "../attachments/resources.mjs";

const voidTags = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const optionalEnd = new Set("html head body p li thead tbody tfoot tr th td colgroup option dt dd".split(" "));
const docTags = new Set(("article section main div figure figcaption h1 h2 h3 h4 h5 h6 p pre code blockquote " +
  "span b strong i em u strike s del a mark sub sup hr br ul ol li label input img video table colgroup col thead tbody tfoot tr th td").split(" "));
const scriptType = /^(?:application|text)\/(?:x-)?(?:java|ecma)script$/i;
const attr = (node, name) => node.attrs?.find(a => a.name === name)?.value;
const at = node => "Line " + node.sourceCodeLocation.startLine + " <" + node.tagName + ">: ";

async function checkScript(node, code) {
  const type = (attr(node, "type") || "").trim().toLowerCase();
  if (attr(node, "src") || (type && type !== "module" && !scriptType.test(type)) || !code.trim()) return false;
  const first = node.sourceCodeLocation.startTag.endLine;
  try {
    if (type === "module") {
      const { transform } = await import("esbuild");
      await transform(code, {loader:"js", logLevel:"silent", sourcefile:"inline.mjs"});
    } else new Script(code, { filename: "inline.js", lineOffset: first - 1 });
  } catch (error) {
    const detail = error.errors?.[0];
    const line = detail?.location ? first + detail.location.line - 1 :
      Number(/^inline\.js:(\d+)/.exec(error.stack)?.[1]) || first;
    throw Error("Inline JavaScript line " + line + ": " + (detail?.text || error.message) + ". Fix the syntax before resubmitting.");
  }
  return true;
}

// Use the same grid and calculator as document editing. Only replace cells
// with changed display values, never serialize the entire user's document.
function inspectTable(node, index, replacements) {
  const grid = tableGrid(node);
  if (!grid.width || !grid.height || grid.matrix.some(row => row.length !== grid.width || row.includes(undefined)))
    throw Error(at(node) + "T" + index + " must have rectangular rows, including merged cells.");
  const entries = tableEntries(grid);
  const audit = formulaAudit("T" + index), changed = new Set();
  for (const cell of entries) {
    const formula = attr(cell.node, "data-formula");
    if (formula === undefined) continue;
    if (!/^=.+/s.test(formula) || formula.length > 8192)
      throw Error("T" + index + "!" + cell.address + ": data-formula must start with = and contain a formula.");
    audit.written.add(cell.node);
  }
  recalculateCells(entries, changed, undefined, audit);
  if (audit.errors.count) throw Error("Check the document formulas: " + audit.errors.examples.join(", "));
  for (const item of changed)
    replacements.push([item.sourceCodeLocation, serializeOuter(item)]);
}

export async function workingMarkup(html, document, draft, previous = "") {
  checkOnlineFileSize(html);
  if (!html.trim() || /^\s*\x60\x60\x60/.test(html))
    throw Error("Expected HTML markup without a Markdown fence.");
  const errors = [];
  const parsed = parse(html, {sourceCodeLocationInfo:true, onParseError(e) {
    if (e.code !== "missing-doctype" && errors.length < 3) errors.push(e);
  }});
  if (errors.length) throw Error("HTML line " + errors[0].startLine + ": " + errors[0].code);
  const stack = [parsed], replacements = [], media = [], ops = [];
  let blocks = 0, scripts = 0, tables = 0;
  while (stack.length) {
    const node = stack.pop();
    if (node.childNodes) for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
    const loc = node.sourceCodeLocation, tag = node.tagName;
    if (!tag || !loc?.startTag) continue;
    blocks++;
    if (!loc.endTag && !voidTags.has(tag) && !optionalEnd.has(tag) &&
        node.namespaceURI === "http://www.w3.org/1999/xhtml")
      throw Error(at(node) + "missing </" + tag + ">.");
    if (!document) {
      if (tag === "script") {
        const code = html.slice(loc.startTag.endOffset, loc.endTag.startOffset);
        if (!previous.includes(html.slice(loc.startOffset, loc.endOffset)) && await checkScript(node, code)) scripts++;
      }
      const src = attr(node, "src");
      if ((tag === "img" || tag === "video") && src && !/^(?:[a-z]+:|\/)/i.test(src) &&
          /\.(?:png|jpe?g|webp|gif|mp4|mov|webm)$/i.test(src) && !previous.includes(src)) {
        ops.push({op:tag === "video" ? "insert_video" : "insert_image", path:src});
        media.push(node);
      }
      continue;
    }
    if (!docTags.has(tag) || tag === "input" && attr(node,"type") !== "checkbox")
      throw Error(at(node) + "Use document body blocks such as <h2>, <p>, <ul> and <table>. Remove page wrappers, scripts and forms.");
    if (node.attrs.some(a => /^on/i.test(a.name) || (["src","href"].includes(a.name) && /^\s*javascript:/i.test(a.value))))
      throw Error(at(node) + "Remove executable attributes from document content.");
    if (tag === "table") inspectTable(node, ++tables, replacements);
    if (tag === "li" && !["ul","ol"].includes(node.parentNode.tagName))
      throw Error(at(node) + "List items belong inside ul or ol.");
    if (tag !== "img" && tag !== "video") continue;
    const src = attr(node, "src"), video = tag === "video";
    const videoId = video && (attr(node, "data-video-id") || (imageUrlPattern.test(src) && src.slice(imagePrefix.length)));
    if (videoId) {
      if (!await isStoredVideo(videoId)) throw Error(at(node) + "Unknown video. Use an uploaded data-video-id or a local video src.");
      if (!attr(node, "data-video-id") || src !== imagePrefix + videoId) {
        node.attrs = node.attrs.filter(a => a.name !== "src" && a.name !== "data-video-id");
        node.attrs.push({name:"data-video-id", value:videoId}, {name:"src",value:imagePrefix + videoId});
        replacements.push([loc, serializeOuter(node)]);
      }
      continue;
    }
    if (!src) {
      if (!video && attr(node, "data-prd-shot"))
        throw Error(at(node) + "Run embed_view_screenshots with document_path and html_path before submitting.");
      throw Error(at(node) + "Provide a valid media source.");
    }
    if (!video && (src.startsWith(imagePrefix) || /^(?:data:image\/|https?:\/\/|\/)/i.test(src))) continue;
    if (/^(?:\/|[a-z]+:)/i.test(src)) throw Error(at(node) + "Use data-video-id or a local media file.");
    ops.push({op:video ? "insert_video" : "insert_image", path:src});
    media.push(node);
  }
  if (!blocks) throw Error("No HTML elements. Use HTML body blocks, not plain text or JSON.");
  const report = document ? {tables} : {scripts_checked:scripts};
  if (!ops.length && !replacements.length) return {html, report};
  return withDocumentOperations(draft, ops, async resolved => {
    for (const [i, op] of resolved.entries()) {
      const node = media[i];
      const src = node.attrs.find(a => a.name === "src");
      src.value = op.video_id ? imagePrefix + op.video_id : op.image_url;
      if (document && op.video_id)
        node.attrs.push({name:"data-video-id", value:op.video_id});
      if (document) replacements.push([node.sourceCodeLocation, serializeOuter(node)]);
      else replacements.push([node.sourceCodeLocation.attrs.src, 'src="' + src.value + '"']);
    }
    let result = "", offset = 0;
    for (const [loc, content] of replacements.sort((a,b) => a[0].startOffset - b[0].startOffset)) {
      if (loc.startOffset < offset) throw Error("Overlapping table and media edits. Move media outside formula cells.");
      result += html.slice(offset, loc.startOffset) + content;
      offset = loc.endOffset;
    }
    return {html:result + html.slice(offset), report};
  });
}
