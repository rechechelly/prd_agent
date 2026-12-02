import { parseFragment, serializeOuter } from "parse5";
import { calculateCell } from "../models/table-calculation.mjs";
import { fault } from "../storage.mjs";
import { applyTableStructure, isTableCell, tableGrid, tableRows } from "./table-structure.mjs";

function cellText(node) {
  if (node.nodeName === "#text") return node.value;
  if (node.tagName === "br") return "\n";
  return (node.childNodes || []).map(cellText).join(isTableCell(node) ? "\n" : "");
}

function tableAt(html, index) {
  const nodes = parseFragment(html, { sourceCodeLocationInfo:true }).childNodes.slice().reverse();
  while (nodes.length) {
    const node = nodes.pop();
    if (node.tagName === "table" && index-- === 0) return node;
    if (node.childNodes) for (let i = node.childNodes.length - 1; i >= 0; i--) nodes.push(node.childNodes[i]);
  }
  mismatch();
}

function mismatch() {
  fault("表格选区或正文已变化，请重新选择", 409);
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

function cellImages(node) {
  if (node.tagName === "img") {
    const src = node.attrs.find(a => a.name === "src")?.value;
    return /^xuye-image:[a-f0-9]{64}$/.test(src) ? [src] : [];
  }
  return (node.childNodes || []).flatMap(cellImages);
}

function describe(entries) {
  const headerValues = new Map(entries.filter(e => /^[A-Z]+1$/.test(e.address))
    .map(e => [e.address,cellText(e.node).slice(0,160)]));
  return JSON.stringify(entries.map(({address,node,header,headerCell}) => {
    const imageIds = cellImages(node);
    return {
    cell:address, header:headerValues.get(headerCell || address.replace(/\d+$/, "1")) ?? header,
    text:cellText(node),
    ...(imageIds.length && { image_ids: imageIds }),
    align:cellAlignment(node) || "left",
    ...mergedAttributes(node),
    };
  }));
}

// Rebind to physical HTML coordinates after a structural edit. Plain value edits
// can use these same coordinates even in imported tables with irregular spans.
function gridPlaces(grid, selected) {
  const columns = new Map();
  for (const row of grid.rows) row.childNodes.filter(isTableCell).forEach((node,i) => columns.set(node,i));
  const places = [], headers = new Map();
  for (const [address,{node,row,column}] of grid.cells) {
    if (row === 0) headers.set(node, {header:cellText(node).slice(0,160),headerCell:address});
    if (selected.has(node)) places.push({address, row, column:columns.get(node), ...headers.get(grid.matrix[0][column])});
  }
  return places;
}

// Keep original bytes outside the selected cells for ordinary value edits.
function selectionParts(html, entries) {
  const gaps = [];
  let end = 0;
  for (const {node} of entries) {
    const location = node.sourceCodeLocation;
    if (!location || location.startOffset < end) mismatch();
    gaps.push(html.slice(end,location.startOffset));
    end = location.endOffset;
  }
  return [...gaps, html.slice(end)];
}

function updateCells(entries, changes) {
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
    const value = calc === undefined ? text : calculateCell(calc, grid, cell, true);
    if (value === undefined && align === undefined) fault("请提供 text、calc 或 align");
    if (typeof value === "string" && value !== grid.cells[cell]) {
      if (/<(?:table|img)\b/i.test(serializeOuter(node))) fault("请保留单元格内的图片和嵌套表格");
      const escaped = value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll("\n","<br>");
      node.childNodes = parseFragment("<p>" + escaped + "</p>").childNodes;
      node.childNodes.forEach(child => { child.parentNode = node; });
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

export function cellSelectionScope(ref, source) {
  if (!Number.isInteger(ref.tableIndex) || ref.tableIndex < 0 || !Array.isArray(ref.cells) ||
      !ref.cells.length || ref.cells.length > 2000) fault("请选择 1 至 2000 个单元格");
  let places = ref.cells;
  if (places.some(c => !c) || new Set(places.map(c => c.address)).size !== places.length) mismatch();
  function locate(html, coordinates = places) {
    const table = tableAt(html,ref.tableIndex);
    const rows = tableRows(table);
    const rowCells = new Map();
    const entries = coordinates.map(({address,row,column,header,headerCell}) => {
      if (!Number.isInteger(row) || !Number.isInteger(column) || !/^[A-Z]{1,4}[1-9]\d*$/.test(address)) mismatch();
      if (!rowCells.has(row)) rowCells.set(row,rows[row]?.childNodes.filter(isTableCell) || []);
      const node = rowCells.get(row)[column];
      if (!node?.sourceCodeLocation) mismatch();
      return {address,node,header,headerCell};
    }).sort((a,b) => a.node.sourceCodeLocation.startOffset - b.node.sourceCodeLocation.startOffset);
    return {table, entries, gaps:selectionParts(html,entries)};
  }
  const base = locate(source);
  const samples = new Map(places.map(c => [c.address,c.sample]));
  if (base.entries.some(({node,address}) => cellText(node).replace(/\s/g,"").slice(0,160) !== samples.get(address))) mismatch();
  const outside = base.table.sourceCodeLocation;
  const prefix = source.slice(0,outside.startOffset), suffix = source.slice(outside.endOffset);
  let gaps = base.gaps, structural = false, pending;
  function current(html) {
    if (pending?.html === html) return pending.state;
    const state = locate(html);
    if (state.gaps.some((s,i) => s !== gaps[i])) mismatch();
    return state;
  }
  function replaceCells(html,changes) {
    const {entries,gaps} = current(html);
    const changed = updateCells(entries,changes);
    if (!changed.size) return html;
    return entries.map(({node},i) => {
      const loc = node.sourceCodeLocation;
      return gaps[i] + (changed.has(node) ? serializeOuter(node) : html.slice(loc.startOffset,loc.endOffset));
    }).join("") + gaps.at(-1);
  }
  return {
    fileId:ref.id, fragment:describe(base.entries), cells:true,
    imageIds: base.entries.flatMap(({node}) => cellImages(node)),
    read(html) {
      const state = current(html);
      return describe(state.entries);
    },
    verifyWrite(html) {
      current(html);
    },
    checkpoint() { return structural ? places.map(p => p.address) : undefined; },
    restore(html, keys) {
      if (!Array.isArray(keys) || new Set(keys).size !== keys.length) mismatch();
      const table = tableAt(html,ref.tableIndex), grid = tableGrid(table), loc = table.sourceCodeLocation;
      const selected = new Set(keys.map(k => grid.cells.get(k)?.node));
      if (selected.has(undefined)) mismatch();
      if (html.slice(0,loc.startOffset) !== prefix || html.slice(loc.endOffset) !== suffix) mismatch();
      places = gridPlaces(grid,selected);
      gaps = locate(html).gaps;
      structural = true;
    },
    replace(html, content) {
      let changes;
      try { changes = JSON.parse(content); } catch { fault("content 须为单元格修改数组的 JSON 字符串"); }
      return replaceCells(html,changes);
    },
    async structure(html, operations, save) {
      if (!Array.isArray(operations) || !operations.length) fault("table_ops 须为非空操作数组");
      if (pending) fault("前一次表格修改仍在保存，请稍后重试", 409);
      if (operations.every(op => op?.op === "set_cells")) {
        let next = html;
        for (const op of operations) next = replaceCells(next,op.cells);
        return save(next);
      }
      const {table,entries} = current(html);
      const grid = tableGrid(table);
      if (entries.some(e => grid.cells.get(e.address)?.node !== e.node)) mismatch();
      const selected = new Set(entries.map(e => e.node));
      function writable(grid) {
        return Array.from(grid.cells, ([address,cell]) => selected.has(cell.node) ? {address,...cell} : null).filter(Boolean);
      }
      for (const op of operations) {
        if (op?.op === "set_cells") updateCells(writable(tableGrid(table)),op.cells);
        else applyTableStructure(table,selected,op);
      }
      const coordinates = gridPlaces(tableGrid(table),selected);
      const next = coordinates.map(cell => cell.address);
      const output = prefix + serializeOuter(table) + suffix;
      const snapshot = locate(output,coordinates);
      pending = {html:output, state:snapshot};
      try {
        const result = await save(output);
        places = coordinates;
        gaps = snapshot.gaps;
        structural = true;
        const sample = next.length <= 16 ? next.join("、") : next[0] + " … " + next.at(-1);
        return result + "。当前选区 " + next.length + " 格" + (sample ? "（" + sample + "）" : "") +
          (next.length > 16 ? "。可用 read_online_file({id,selection:true}) 核对当前坐标" : "");
      } finally { pending = undefined; }
    },
  };
}
