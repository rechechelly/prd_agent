import { coveredCellAnchor, intersectingMerges, mergeSummary } from "../../shared/workbook-ranges.mjs";
import { cellAddress } from "../../shared/table-cells.mjs";
import { createWorkbook, workbookRange } from "../../shared/workbook.mjs";
import { cellContent, workbookCellDetails } from "../../shared/workbook-formulas.mjs";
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
  const describe = workbookCellDetails(book);
  const rangeCount = [...sheets.values()].reduce((n, ranges) => n + ranges.size, 0);
  const sampleSize = Math.floor(200 / rangeCount);
  return [...sheets].map(([sheet, ranges]) => {
    const seen = new Set(), cells = [];
    const merges = new Set();
    let nextRead;
    for (const box of ranges.values()) {
      for (const range of intersectingMerges(sheet, box)) merges.add(range);
      let remaining = Math.floor(12000 / rangeCount), taken = 0;
      sample: for (let row = box.top; row <= box.bottom; row++) {
        for (let col = box.left; col <= box.right; col++) {
          const address = cellAddress(row, col);
          const anchor = coveredCellAnchor(sheet, address) ?? address;
          if (seen.has(anchor)) continue;
          const cell = sheet.cells[anchor];
          const entry = { address: anchor, ...cellContent(describe(sheet.id, anchor)),
            ...(cell?.style?.numberFormat && { number_format: cell.style.numberFormat }) };
          remaining -= JSON.stringify(entry).length;
          if (taken >= sampleSize || remaining < 0) {
            const width = Math.min(100, box.right - col + 1);
            const rows = col === box.left ? Math.floor(100 / width) : 1;
            const end = cellAddress(Math.min(box.bottom, row + rows - 1), col + width - 1);
            nextRead ??= { id: doc.id, sheet: sheet.id, range: address === end ? address : address + ":" + end };
            break sample;
          }
          seen.add(anchor);
          cells.push(entry);
          taken++;
        }
      }
    }
    return { kind: "sheet_range", id: doc.id, title: doc.title, sheet: sheet.id, sheet_name: sheet.name,
      ranges: [...ranges.keys()], ...mergeSummary([...merges]), content_version: version, ...(book.date1904 && { date1904: true }), cells, truncated: !!nextRead,
      ...(nextRead && { read_online_table: nextRead }) };
  });
}
