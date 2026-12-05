import { validateWorkbook } from "../../../shared/workbook.mjs";
import { address } from "./geometry";
import { checkSize, rangeLabel } from "./ranges";

export function replaceSheet(book, sheet, fields) {
  return validateWorkbook({ ...book, sheets: book.sheets.map((s) => (s === sheet ? { ...s, ...fields } : s)) });
}

export function mergeSelection(book, sheet, area, merges) {
  const range = rangeLabel(area);
  if (sheet.merges?.includes(range))
    return replaceSheet(book, sheet, { merges: sheet.merges.filter((r) => r !== range) });
  checkSize(area.bottom - area.top + 1, area.right - area.left + 1);
  if (
    merges.some(
      (r) => r.top <= area.bottom && r.bottom >= area.top && r.left <= area.right && r.right >= area.left,
    )
  )
    throw Error("请先取消与选区重叠的合并单元格");
  const occupied = [];
  for (let r = area.top; r <= area.bottom; r++)
    for (let c = area.left; c <= area.right; c++) {
      if (r === area.top && c === area.left) continue;
      const key = address(r, c),
        cell = sheet.cells[key];
      if (cell && (cell.value != null || cell.formula)) occupied.push(key);
    }
  if (occupied.length && !window.confirm("合并后只保留左上角的内容。继续合并？")) return book;
  let cells = sheet.cells;
  if (occupied.length) {
    cells = { ...cells };
    for (const key of occupied) {
      const { value, formula, excelError, excelValue, ...format } = cells[key];
      if (Object.keys(format).length) cells[key] = format;
      else delete cells[key];
    }
  }
  return replaceSheet(book, sheet, { cells, merges: [...(sheet.merges || []), range] });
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

export function selectionBorder(mode, areas, row, column) {
  if (mode === "all") return 15;
  if (mode === "bottom") return 4;
  if (mode === "none") return 0;
  let mask = 0;
  for (const area of areas) {
    if (row < area.top || row > area.bottom || column < area.left || column > area.right) continue;
    if (row === area.top) mask |= 1;
    if (column === area.right) mask |= 2;
    if (row === area.bottom) mask |= 4;
    if (column === area.left) mask |= 8;
  }
  return mask;
}
