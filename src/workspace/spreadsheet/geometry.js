import { filterHeaderRow, rowFilter } from "../../../shared/workbook-filters.mjs";
import { cellAddress, cellIndices, columnLabel } from "../../../shared/table-cells.mjs";

import { WORKBOOK_LIMITS, workbookRange } from "../../../shared/workbook.mjs";

export const { rows: ROWS, columns: COLS } = WORKBOOK_LIMITS;
export const address = (r, c) => cellAddress(r + 1, c + 1);
export const columnName = (c) => columnLabel(c + 1);
export const limit = (n, low, high) => Math.min(high, Math.max(low, n));

export function selectionBounds(a, b) {
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.column, b.column),
    right: Math.max(a.column, b.column),
  };
}

export function readAddress(text) {
  const pos = cellIndices(text.trim().toUpperCase());
  if (pos.row >= ROWS || pos.column >= COLS) throw RangeError("超出工作表范围");
  return pos;
}

export function sizedAxis(count, regular, exceptions) {
  const changes = [...exceptions].sort((a, b) => a[0] - b[0]);
  let sum = 0;
  const ends = changes.map(([, size]) => (sum += size - regular));
  function offset(i) {
    let a = 0,
      b = changes.length;
    while (a < b) {
      const m = Math.floor((a + b) / 2);
      if (changes[m][0] < i) a = m + 1;
      else b = m;
    }
    return regular * i + (ends[a - 1] || 0);
  }
  function index(px) {
    let a = 0,
      b = count - 1;
    while (a < b) {
      const m = Math.ceil((a + b) / 2);
      if (offset(m) <= px) a = m;
      else b = m - 1;
    }
    return a;
  }
  return { count, offset, index, size: (i) => offset(i + 1) - offset(i) };
}

export function visibleIndex(index, step, hidden, maximum) {
  if (!hidden.has(index)) return index;
  let next = index;
  while (next >= 0 && next < maximum && hidden.has(next)) next += step;
  if (next >= 0 && next < maximum) return next;
  next = index;
  while (hidden.has(next)) next -= step;
  return next;
}

const layoutCache = new WeakMap();
function measureSheet(sheet, value) {
  let lastRow = 0,
    lastCol = 0;
  const rows = new Set([0]),
    rowHeights = { ...sheet.rowHeights };
  let context;
  for (const key of Object.keys(sheet.cells)) {
    const { row, column } = cellIndices(key);
    rows.add(row);
    const cell = sheet.cells[key],
      style = cell.style;
    if ((style?.wrap || style?.fontSize > 14) && !sheet.rowHeights?.[row + 1]) {
      const size = style.fontSize || 11;
      let lines = 1;
      if (style.wrap) {
        context ||= document.createElement("canvas").getContext("2d");
        context.font = (style.bold ? "bold " : "") + size + "pt " + (style.fontFamily || "serif");
        const width = Math.max(
          12,
          (sheet.columnWidths?.[columnName(column)] || 16) * 7 - 12 - (style.indent || 0) * 12,
        );
        lines = String(value(sheet.id, key))
          .split("\n")
          .reduce((n, line) => n + Math.max(1, Math.ceil(context.measureText(line).width / width)), 0);
      }
      rowHeights[row + 1] = Math.max(rowHeights[row + 1] || 0, Math.ceil(lines * size * 1.35 + 7));
    }
    lastRow = Math.max(lastRow, row);
    lastCol = Math.max(lastCol, column);
  }
  const merges = (sheet.merges || []).map((range) => {
    const [a, b] = range.split(":").map(readAddress);
    return selectionBounds(a, b || a);
  });
  for (const area of merges) {
    lastRow = Math.max(lastRow, area.bottom);
    lastCol = Math.max(lastCol, area.right);
  }
  const hiddenRows = new Set((sheet.hiddenRows || []).map((n) => n - 1));
  const hiddenCols = new Set((sheet.hiddenColumns || []).map((n) => n - 1));
  for (const n of hiddenRows) lastRow = Math.min(ROWS - 1, Math.max(lastRow, n + 1));
  for (const n of hiddenCols) lastCol = Math.min(COLS - 1, Math.max(lastCol, n + 1));
  return {
    dataRows: [...rows].sort((a, b) => a - b),
    lastRow,
    lastCol,
    merges,
    hiddenRows,
    hiddenCols,
    rowHeights,
  };
}

export function sheetGeometry(sheet, value, settings, display) {
  let base = layoutCache.get(sheet);
  if (!base || base.value !== value) {
    base = { ...measureSheet(sheet, value), value };
    layoutCache.set(sheet, base);
  }
  const { dataRows, lastRow, lastCol, merges, hiddenRows, hiddenCols, rowHeights } = base;
  const filters = settings.filters || {};
  const header = filterHeaderRow(settings);
  const range = settings.filterRange && workbookRange(settings.filterRange);
  const filterLastRow = range ? range.bottom - 1 : lastRow;
  const accepts = rowFilter(sheet, filters, value, display);
  const visible = Object.keys(filters).length ? [] : null;
  if (visible) {
    for (let row = 0; row < header; row++) if (!hiddenRows.has(row)) visible.push(row);
    for (const row of dataRows)
      if (row >= header && row <= filterLastRow && !hiddenRows.has(row) && accepts(row)) visible.push(row);
    for (let row = filterLastRow + 1; row <= lastRow; row++)
      if (!hiddenRows.has(row)) visible.push(row);
  }
  if (visible && !visible.length) visible.push(visibleIndex(0, 1, hiddenRows, ROWS));
  const ranks = visible && new Map();
  visible?.forEach((row, i) => ranks.set(row, i));
  return {
    visible,
    filterHeaderRow: header,
    filterLastRow,
    filterFirstColumn: range ? range.left - 1 : 0,
    filterLastColumn: range ? range.right - 1 : COLS - 1,
    hiddenRows,
    hiddenCols,
    dataRows,
    rank: (row) => (ranks ? ranks.get(row) : row),
    physical: (i) => (visible ? visible[i] : i),
    lastRow,
    lastCol,
    merges,
    widths: [
      ...Object.entries(sheet.columnWidths || {})
        .map(([col, w]) => [cellIndices(col + "1").column, limit(Math.round(w * 7 + 5), 28, 800)])
        .filter(([i]) => !hiddenCols.has(i)),
      ...Array.from(hiddenCols, (i) => [i, 0]),
    ],
    heights: [
      ...Object.entries(rowHeights).flatMap(([row, h]) => {
        const i = ranks ? ranks.get(Number(row) - 1) : Number(row) - 1;
        return i == null || hiddenRows.has(Number(row) - 1)
          ? []
          : [[i, limit(Math.round((h * 4) / 3), 18, 400)]];
      }),
      ...(ranks ? [] : Array.from(hiddenRows, (i) => [i, 0])),
    ],
  };
}
