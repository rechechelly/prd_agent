import { defaultTreeAdapter as dom, parseFragment } from "parse5";
import { calculateCell } from "../models/table-calculation.mjs";
import { fault } from "../storage.mjs";
import { isTableCell } from "./table-structure.mjs";
import { describeCellImages, editCellImage, isCellImageEdit } from "./cell-images.mjs";

export function cellText(node) {
  if (node.nodeName === "#text") return node.value;
  if (node.tagName === "br") return "\n";
  return (node.childNodes || []).map(cellText).join(isTableCell(node) ? "\n" : "");
}

function cellAlignment(node) {
  return node.attrs.find(a => a.name === "style")?.value.match(/(?:^|;)\s*text-align\s*:\s*(left|center|right)\s*(?:;|$)/i)?.[1] ||
    node.attrs.find(a => a.name === "align")?.value;
}

function mergedAttributes(node) {
  const spans = {};
  for (const {name,value} of node.attrs) {
    if ((name !== "rowspan" && name !== "colspan") || !/^\d+$/.test(value.trim())) continue;
    const n = Number(value);
    if (Number.isSafeInteger(n) && (n > 1 || (name === "rowspan" && n === 0))) spans[name] = n;
  }
  return spans;
}

export function describeCells(entries) {
  const headerValues = new Map(entries.filter(e => /^[A-Z]+1$/.test(e.address))
    .map(e => [e.address,cellText(e.node).slice(0,160)]));
  return entries.map(({address,node,header,headerCell}) => {
    const images = describeCellImages(node);
    return {
      cell:address, header:headerValues.get(headerCell || address.replace(/\d+$/, "1")) ?? header,
      text:cellText(node), ...(images.length && { images }),
      align:cellAlignment(node) || "left", ...mergedAttributes(node),
    };
  });
}

export function isCellEdit(op) {
  return op?.op === "set_cells" || isCellImageEdit(op?.op);
}

function setCellText(cell, value) {
  const escaped = value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll("\n","<br>");
  const [paragraph] = parseFragment("<p>" + escaped + "</p>").childNodes;
  const texts = [];
  let hasImage = false, hasBreak = false;
  function collect(node) {
    if (node.tagName === "table") fault("该格含嵌套表格，请选中内层单元格，或在文档中编辑具体段落。");
    if (node.tagName === "img") hasImage = true;
    if (node.tagName === "br") hasBreak = true;
    if (node.nodeName === "#text" && node.value.trim()) texts.push(node);
    for (const child of node.childNodes || []) collect(child);
  }
  collect(cell);
  if (texts.length === 1 && !hasBreak) {
    const [before] = texts, parent = before.parentNode;
    for (const child of paragraph.childNodes) dom.insertBefore(parent, child, before);
    dom.detachNode(before);
    return;
  }
  if (hasImage) {
    if (texts.length) fault("该格含图片及多段文字，请在文档中选中要改的文字；原有图文已保留。");
  } else cell.childNodes = [];
  dom.appendChild(cell, paragraph);
}

export function updateCells(entries, op) {
  if (isCellImageEdit(op.op)) {
    const target = entries.find(entry => entry.address === op.cell);
    if (!target) fault("目标图片的单元格未选中");
    return editCellImage(target.node, op) ? [target.node] : [];
  }
  const changes = op.cells;
  if (!Array.isArray(changes) || !changes.length) fault("请提供要修改的单元格");
  const selected = new Map(entries.map(e => [e.address, e.node]));
  const grid = {cells:Object.fromEntries(entries.map(e => [e.address, cellText(e.node)]))};
  const seen = new Set(), changed = new Set();
  for (const change of changes) {
    const node = selected.get(change?.cell);
    if (!node || seen.has(node)) fault("目标单元格未选中或重复");
    seen.add(node);
    const {cell, text, align, calc} = change;
    if (calc !== undefined && text !== undefined) fault("text 与 calc 请只传一项");
    if (text !== undefined && typeof text !== "string") fault("text 须为字符串");
    if (text && /!\[[^\]]*\]\(\s*<?(?:xuye-image:|data:image\/)/i.test(text))
      fault("set_cells.text 只接受文字。插图请用 insert_image 并传入 cell 和 image_id。");
    const value = calc === undefined ? text : calculateCell(calc, grid, cell, true);
    if (value === undefined && align === undefined) fault("请提供 text、calc 或 align");
    if (typeof value === "string" && value !== grid.cells[cell]) {
      setCellText(node, value);
      changed.add(node);
    }
    if (align !== undefined) {
      if (!["left","center","right"].includes(align)) fault("align 须为 left、center 或 right");
      if (cellAlignment(node) === align) continue;
      changed.add(node);
      let style = node.attrs.find(a => a.name === "style");
      if (!style) node.attrs.push(style = {name:"style",value:""});
      style.value = style.value.split(";").filter(rule => rule.trim() && !/^\s*text-align\s*:/i.test(rule))
        .concat("text-align:" + align).join(";");
    }
  }
  return changed;
}
