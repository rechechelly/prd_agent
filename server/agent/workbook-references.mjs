import { cellAddress, forEachTableOperation } from "../../shared/table-cells.mjs";
import { createWorkbook, workbookRange, workbookSheet } from "../../shared/workbook.mjs";
import { describeWorkbookCells } from "../workspace/spreadsheet.mjs";
import { fault } from "../storage.mjs";
import { contentVersion } from "../workspace/online-files.mjs";

// Resolve addresses against the saved version that was visible when they were quoted.
export function workbookReferences(refs, doc) {
  if (refs != null && !Array.isArray(refs)) fault("引用格式有误");
  const selected = (refs ?? []).filter(ref => ref?.kind === "sheet_range");
  if (!selected.length) return [];
  const book = doc.workbook ?? createWorkbook();
  const version = contentVersion(JSON.stringify(book));
  const sheets = new Map();
  let count = 0;
  for (const ref of selected) {
    const sheet = book.sheets.find(tab => tab.id === ref.sheet);
    if (doc.type !== "表格" || ref.id !== doc.id || ref.version !== version || !sheet)
      fault("工作簿或引用的工作表已变化，请重新选择单元格后发送。", 409);
    if (!Array.isArray(ref.ranges) || !ref.ranges.length || (count += ref.ranges.length) > 64)
      fault("每次提问可引用 1–64 个单元格区域，请重新选择。");
    if (!sheets.has(sheet)) sheets.set(sheet, new Map());
    for (const range of ref.ranges) {
      if (typeof range !== "string" || !/^[a-z]{1,3}[1-9]\d{0,6}(?::[a-z]{1,3}[1-9]\d{0,6})?$/i.test(range))
        fault("选区请使用 A2 或 A2:A10 这样的单元格地址。");
      let box;
      try { box = workbookRange(range); } catch (error) { fault(error.message); }
      const start = cellAddress(box.top, box.left), end = cellAddress(box.bottom, box.right);
      sheets.get(sheet).set(start === end ? start : start + ":" + end, box);
    }
  }
  const describe = describeWorkbookCells(book);
  const rangeCount = [...sheets.values()].reduce((n, ranges) => n + ranges.size, 0);
  const sampleSize = Math.floor(200 / rangeCount);
  return [...sheets].map(([sheet, ranges]) => {
    const seen = new Set(), cells = [];
    let nextRead;
    for (const box of ranges.values()) {
      let remaining = Math.floor(12000 / rangeCount), taken = 0;
      sample: for (let row = box.top; row <= box.bottom; row++) {
        for (let col = box.left; col <= box.right; col++) {
          const address = cellAddress(row, col);
          if (seen.has(address)) continue;
          const cell = sheet.cells[address];
          const entry = { address, ...describe(sheet.id, address),
            ...(cell?.style?.numberFormat && { number_format: cell.style.numberFormat }) };
          remaining -= JSON.stringify(entry).length;
          if (taken >= sampleSize || remaining < 0) {
            const width = Math.min(100, box.right - col + 1);
            const rows = col === box.left ? Math.floor(100 / width) : 1;
            const end = cellAddress(Math.min(box.bottom, row + rows - 1), col + width - 1);
            nextRead ??= { id: doc.id, sheet: sheet.id, range: address === end ? address : address + ":" + end };
            break sample;
          }
          seen.add(address);
          cells.push(entry);
          taken++;
        }
      }
    }
    return { kind: "sheet_range", id: doc.id, title: doc.title, sheet: sheet.id, sheet_name: sheet.name,
      ranges: [...ranges.keys()], content_version: version, ...(book.date1904 && { date1904: true }), cells, truncated: !!nextRead,
      ...(nextRead && { read_online_file: nextRead }) };
  });
}

// Check the union of quoted rectangles. Its horizontal coverage changes only at a row edge.
function covered(target, ranges) {
  const bands = new Set([target.top]);
  for (const box of ranges) {
    if (box.top > target.top && box.top <= target.bottom) bands.add(box.top);
    if (box.bottom >= target.top && box.bottom < target.bottom) bands.add(box.bottom + 1);
  }
  for (const row of bands) {
    let next = target.left;
    for (const box of ranges) {
      if (box.top <= row && box.bottom >= row && box.left <= next) next = Math.max(next, box.right + 1);
      if (next > target.right) break;
    }
    if (next <= target.right) return false;
  }
  return true;
}

export function checkReferencedCells(node, references, operations) {
  const refs = references?.filter(ref => ref.id === node.id);
  if (!refs?.length) return;
  const allowed = new Map(refs.map(ref => [ref.sheet, ref.ranges.map(workbookRange).sort((a,b) => a.left - b.left)]));
  const created = new Set();
  forEachTableOperation(operations, op => {
    if (op.op === "add_sheet" || op.op === "query_to_sheet") {
      created.add(op.name?.toLowerCase());
      return;
    }
    if (created.has(op.sheet?.toLowerCase())) return;
    if (!["set_cells", "fill_range"].includes(op.op)) throw Error("行列或工作表结构操作会超出本轮引用的单元格。");
    const id = workbookSheet(node.workbook, op.sheet).id;
    const ranges = allowed.get(id) ?? [];
    const targets = op.op === "fill_range" ? [op.range] : op.cells.map(entry => entry.cell);
    if (targets.some(target => !covered(workbookRange(target), ranges)))
      throw Error("写入范围超出本轮引用的单元格。");
  });
}
