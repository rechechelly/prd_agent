import { TableMap } from "@tiptap/pm/tables";
import { targetChars } from "../../shared/completion-targets.mjs";
import {
  cellAddress, completionTableLimit, referenceTableCellLimit, referenceTableTextLimit, tableCellTextLimit, tableId,
} from "../../shared/table-cells.mjs";

const indexCache = new WeakMap();

export function documentTableIndex(doc) {
  let tables = indexCache.get(doc);
  if (!tables) {
    tables = [];
    doc.descendants((node, start) => {
      if (node.type.spec.tableRole === "table")
        tables.push({node, start, after:start + node.nodeSize, id:tableId(tables.length)});
      return !node.isTextblock;
    });
    indexCache.set(doc, tables);
  }
  return tables;
}

function referenceText(cell) {
  let text = "";
  function visit(node) {
    if (node.type.spec.tableRole === "table") return;
    if (node.isText) text += node.text.slice(0, tableCellTextLimit + 1 - text.length);
    else if (node.type.name === "image") text += "[Image]";
    else if (node.type.name === "hardBreak") text += " ";
    else {
      if (node.isTextblock && text) text += " ";
      for (let i = 0; i < node.childCount && text.length <= tableCellTextLimit; i++) visit(node.child(i));
    }
  }
  visit(cell);
  return text.trim();
}

// Include headers and the last row (often the total) even when only part of a large table fits.
function* sampleRows(height, preceding) {
  if (height) yield 0;
  if (height > 1) yield height - 1;
  for (let n = 1; n < height - 1; n++) yield preceding ? height - n - 1 : n;
}

function* referenceCells(node, map, preceding, result) {
  let scanned = 0;
  for (const row of sampleRows(map.height, preceding)) {
    const rowNode = node.child(row);
    let child = 0;
    for (let col = 0; col < map.width; col++) {
      if (++scanned > referenceTableCellLimit * 8) { result.truncated = true; return; }
      const i = row * map.width + col, pos = map.map[i];
      if (!pos || col && map.map[i-1] === pos || row && map.map[i-map.width] === pos) continue;
      const cell = rowNode.maybeChild(child++);
      if (!cell) continue;
      let text = referenceText(cell);
      if (!text) continue;
      if (text.length > tableCellTextLimit) {
        text = text.slice(0, tableCellTextLimit - 1) + "…";
        result.truncated = true;
      }
      yield [cellAddress(row+1, col+1), text];
    }
  }
}

export function referenceTablesAt($from, excludedTableStarts = []) {
  const excluded = new Set(excludedTableStarts), pos = $from.pos;
  const distance = t => Math.max(0, t.start - pos, pos - t.after);
  const nearby = documentTableIndex($from.doc).filter(t => !excluded.has(t.start) && distance(t) <= targetChars)
    .sort((a,b) => distance(a) - distance(b) || a.start - b.start);
  const selected = new Set([nearby.find(t => t.after <= pos), nearby.find(t => t.start >= pos)].filter(Boolean));
  for (const t of nearby) {
    if (selected.size >= completionTableLimit) break;
    selected.add(t);
  }
  const results = [], pending = [];
  for (const {id,node,after} of [...selected].sort((a,b) => a.start - b.start)) {
    const map = TableMap.get(node);
    const result = {id, width:map.width, height:map.height, cells:Object.create(null)};
    results.push(result);
    pending.push({result, entries:referenceCells(node,map,after <= pos,result)});
  }
  let cellsLeft = referenceTableCellLimit, charsLeft = referenceTableTextLimit;
  while (pending.length) {
    const item = pending.shift(), {done,value} = item.entries.next();
    if (done) continue;
    if (!cellsLeft || !charsLeft) { item.result.truncated = true; continue; }
    const [address,text] = value;
    if (text.length > charsLeft) item.result.truncated = true;
    else {
      item.result.cells[address] = text;
      charsLeft -= text.length;
      cellsLeft--;
    }
    pending.push(item);
  }
  return results;
}
