import { defaultTreeAdapter as dom, html } from "parse5";
import { fault } from "../storage.mjs";
import { imageIdPattern } from "../attachments/image-source.mjs";

const imageOps = new Set(["insert_image", "edit_image", "delete_image"]);
export const isCellImageEdit = op => imageOps.has(op);
const imageAttributes = {image_id:"src", alt:"alt", width:"width", height:"height"};

export function cellImages(node, includeNested) {
  if (node.tagName === "img") return [node];
  if (!includeNested && node.tagName === "table") return [];
  return (node.childNodes || []).flatMap(child => cellImages(child, includeNested));
}

// The entire selection is visible to the model, while an edit addresses only the named cell.
export function selectionImageIds(cell) {
  return cellImages(cell, true).map(node => node.attrs.find(a => a.name === "src")?.value)
    .filter(src => imageIdPattern.test(src));
}

export function describeCellImages(cell) {
  return cellImages(cell).map((node, i) => {
    const {src, alt, width, height} = Object.fromEntries(node.attrs.map(a => [a.name, a.value]));
    return {image_index:i + 1, ...(imageIdPattern.test(src) && {image_id:src}),
      ...(alt && {alt:alt.slice(0, 200)}), ...(width && {width}), ...(height && {height})};
  });
}

export function editCellImage(cell, op) {
  const inserting = op.op === "insert_image";
  const target = inserting ? dom.createElement("img", html.NS.HTML, []) :
    cellImages(cell)[op.image_index - 1];
  if (!inserting && (!Number.isSafeInteger(op.image_index) || !target))
    fault("请按单元格中的 image_index 指定图片，序号从 1 开始。可用 read_online_file({id,view:'tables',table,range}) 查看该格图片。");
  if (op.op === "delete_image") {
    dom.detachNode(target);
    if (!cell.childNodes.some(node => node.tagName || node.value?.trim()))
      dom.appendChild(cell, dom.createElement("p", html.NS.HTML, []));
    return true;
  }
  if ((inserting || op.image_id !== undefined) && !imageIdPattern.test(op.image_id))
    fault("请使用图片附件或来源文档中的 image_id。");
  if (op.alt !== undefined && typeof op.alt !== "string") fault("alt 须为文字");
  for (const size of [op.width, op.height]) {
    if (size !== undefined && (!Number.isSafeInteger(size) || size < 1)) fault("图片宽高须为正整数像素");
  }
  const fields = Object.entries(imageAttributes).filter(([key]) => op[key] !== undefined);
  if (!fields.length) fault("请提供要修改的 image_id、alt、width 或 height");
  let changed = false;
  for (const [key,name] of fields) {
    const attr = target.attrs.find(a => a.name === name);
    const value = String(op[key]);
    if (attr?.value === value) continue;
    if (attr) attr.value = value;
    else target.attrs.push({name,value});
    changed = true;
  }
  if (inserting) {
    const [only] = cell.childNodes;
    if (cell.childNodes.length === 1 && only.tagName === "p" && !only.attrs.length && !only.childNodes.length)
      dom.detachNode(only);
    dom.appendChild(cell, target);
  }
  return changed;
}
