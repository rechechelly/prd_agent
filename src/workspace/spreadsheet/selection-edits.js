import { ui } from "../../i18n.js";
import { applyWorkbookOperations, validateWorkbook } from "../../../shared/workbook.mjs";
import { rangeLabel } from "./ranges";

export function replaceSheet(book, sheet, fields) {
  return validateWorkbook({ ...book, sheets: book.sheets.map((s) => (s === sheet ? { ...s, ...fields } : s)) });
}

export function mergeTarget(areas, merges) {
  if (areas.length !== 1 || areas[0].axis) return;
  const [area] = areas;
  const single = area.top === area.bottom && area.left === area.right;
  const overlap = merges.find(m => m.top <= area.bottom && m.bottom >= area.top &&
    m.left <= area.right && m.right >= area.left);
  if (!overlap) return single ? undefined : { area, merged: false };
  if (single || (overlap.top === area.top && overlap.bottom === area.bottom &&
      overlap.left === area.left && overlap.right === area.right)) return { area: overlap, merged: true };
}

export function mergeSelection(book, sheet, { area, merged }) {
  const op = { op: merged ? "unmerge_cells" : "merge_cells", sheet: sheet.id, range: rangeLabel(area) };
  try {
    return applyWorkbookOperations(book, [op]);
  } catch (error) {
    if (error.code !== "MERGE_OCCUPIED") throw error;
    if (!window.confirm(ui("合并后只保留左上角的内容。继续合并？"))) return book;
    return applyWorkbookOperations(book, [{ ...op, discard_covered: true }]);
  }
}

// A header on either side of a hidden block can restore it, including at the sheet edge.
export function hiddenSelection(sheet, axis, area) {
  const rows = axis === "row",
    field = rows ? "hiddenRows" : "hiddenColumns";
  const start = 1 + (rows ? area.top : area.left),
    end = 1 + (rows ? area.bottom : area.right);
  const hidden = new Set(sheet[field]);
  let first = start,
    last = end;
  while (hidden.has(first - 1)) first--;
  while (hidden.has(last + 1)) last++;
  const restore = [...hidden].filter((n) => n >= first && n <= last);
  return {
    canRestore: !!restore.length,
    update(unhide) {
      if (unhide) for (const index of restore) hidden.delete(index);
      else for (let index = start; index <= end; index++) hidden.add(index);
      return { [field]: [...hidden].sort((a, b) => a - b) };
    },
  };
}

export function selectionBorder(mode, areas, row, column, current = 0) {
  if (mode === "all") return 15;
  if (mode === "none") return 0;
  let mask = current;
  for (const area of areas) {
    if (row < area.top || row > area.bottom || column < area.left || column > area.right) continue;
    if (row === area.bottom) mask |= 4;
    if (mode === "bottom") continue;
    if (row === area.top) mask |= 1;
    if (column === area.right) mask |= 2;
    if (column === area.left) mask |= 8;
  }
  return mask;
}
