import { completionImageLimit, completionImageChars, inlineImage } from "../../shared/completion-images.mjs";
import { cellAddress } from "../../shared/table-cells.mjs";
import { TableMap } from "@tiptap/pm/tables";
import { fetchPastedImage } from "./document-image";

const cached = new WeakMap();

async function previewData(image, src) {
  if (inlineImage.test(src) && src.length <= completionImageChars) return src;
  async function draw(img) {
    await img.decode();
    const scale = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  }
  try { return await draw(image); }
  catch {
    const copy = new Image();
    copy.src = await fetchPastedImage(src);
    return draw(copy);
  }
}

async function imageData(img, src) {
  let entry = cached.get(img);
  if (!entry || entry.src !== src) {
    entry = {src, data:previewData(img,src)};
    cached.set(img, entry);
  }
  try { return await entry.data; }
  catch { cached.delete(img); }
}

export async function completionImages(view, cursor, tableSpans, signal) {
  const {doc} = view.state;
  const from = Math.max(0, Math.min(cursor - 3501, tableSpans ? tableSpans[0].start - 1500 : cursor));
  const to = Math.min(doc.content.size, Math.max(cursor + 1001, tableSpans?.at(-1).after ?? cursor));
  const found = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === "image") found.push({node, pos});
  });
  found.sort((a,b) => Math.abs(cursor-a.pos) - Math.abs(cursor-b.pos));
  const sources = new Set(), nearest = [];
  for (const item of found) {
    const {src} = item.node.attrs;
    if (sources.has(src)) continue;
    sources.add(src);
    nearest.push(item);
    if (nearest.length === completionImageLimit) break;
  }
  if (!nearest.length) return;
  return Promise.all(nearest.map(async ({node,pos}) => {
    signal.throwIfAborted();
    const src = node.attrs.src;
    const at = doc.resolve(pos);
    let location = pos < cursor ? "Before cursor" : "After cursor";
    for (let d = at.depth; d >= 3; d--) {
      if (!["cell","header_cell"].includes(at.node(d).type.spec.tableRole)) continue;
      const rect = TableMap.get(at.node(d-2)).findCell(at.before(d)-at.start(d-2));
      const tableId = tableSpans?.find(t => t.start === at.before(d-2))?.id;
      location += " · " + (tableId ? tableId + "." : "") + cellAddress(rect.top+1, rect.left+1);
      break;
    }
    const dom = view.nodeDOM(pos);
    const img = dom instanceof HTMLImageElement ? dom : dom?.querySelector("img");
    const url = img && await imageData(img, src);
    const available = url && inlineImage.test(url) && url.length <= completionImageChars;
    return {location, alt:String(node.attrs.alt || "").slice(0,160), ...(available ? {url} : {unavailable:true})};
  }));
}
