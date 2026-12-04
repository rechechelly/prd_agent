import { cellAddress, cellIndices } from "../../../shared/table-cells.mjs";

import { WORKBOOK_LIMITS } from "../../../shared/workbook.mjs";

export const { rows: ROWS, columns: COLS } = WORKBOOK_LIMITS;
export const address = (r, c) => cellAddress(r + 1, c + 1);
export const columnName = (c) => address(0, c).slice(0, -1);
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

export function sheetGeometry(sheet, value, filters) {
  let lastRow = 0,
    lastCol = 0;
  const rows = new Set([0]);
  for (const key of Object.keys(sheet.cells)) {
    const { row, column } = cellIndices(key);
    rows.add(row);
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
  const matches = Object.entries(filters);
  const visible = matches.length
    ? [...rows]
        .sort((a, b) => a - b)
        .filter(
          (row) =>
            row === 0 ||
            matches.every(
              ([col, expected]) => String(value(sheet.id, col + (row + 1)) ?? "") === String(expected),
            ),
        )
    : null;
  const ranks = visible && new Map(visible.map((row, i) => [row, i]));
  return {
    visible,
    rank: (row) => (ranks ? ranks.get(row) : row),
    physical: (i) => (visible ? visible[i] : i),
    lastRow,
    lastCol,
    merges,
    widths: Object.entries(sheet.columnWidths || {}).map(([col, w]) => [
      cellIndices(col + "1").column,
      limit(Math.round(w * 7 + 5), 28, 800),
    ]),
    heights: Object.entries(sheet.rowHeights || {}).flatMap(([row, h]) => {
      const i = ranks ? ranks.get(Number(row) - 1) : Number(row) - 1;
      return i == null ? [] : [[i, limit(Math.round((h * 4) / 3), 18, 400)]];
    }),
  };
}
