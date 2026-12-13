import { ui } from "../../i18n.js";
import { filterHeaderRow, rowFilter } from "../../../shared/workbook-filters.mjs";
import { cellAddress, cellIndices, columnLabel } from "../../../shared/table-cells.mjs";

import { WORKBOOK_LIMITS, workbookRange } from "../../../shared/workbook.mjs";
import { measureCell } from "./cell-format";

export const { rows: ROWS, columns: COLS } = WORKBOOK_LIMITS;
export const address = (r, c) => cellAddress(r + 1, c + 1);
export const columnName = (c) => columnLabel(c + 1);
export const limit = (n, low, high) => Math.min(high, Math.max(low, n));
export const defaultAxisSize = { column: 116, row: 29 };
export const clampAxisSize = (axis, px) =>
  axis === "column" ? limit(Math.round(px), 28, 800) : limit(Math.round(px), 18, 400);

export function sheetDimension(axis, index, px, sheet) {
  if (axis === "column")
    return { columnWidths: { ...sheet.columnWidths, [columnName(index)]: (px - 5) / 7 } };
  return { rowHeights: { ...sheet.rowHeights, [index + 1]: px * 3 / 4 } };
}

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
  if (pos.row >= ROWS || pos.column >= COLS) throw RangeError(ui("超出工作表范围"));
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

// During a drag only one axis entry changes. Keep the precomputed offsets for all others.
export function resizedAxis(base, i, px) {
  const start = base.offset(i), delta = px - base.size(i);
  return {
    count: base.count,
    size: n => n === i ? px : base.size(n),
    offset: n => base.offset(n) + (n > i ? delta : 0),
    index: pos => pos < start ? base.index(pos) : pos < start + px ? i : base.index(pos - delta),
  };
}

const layoutCache = new WeakMap();
const wrappedHeights = new WeakMap();

function wrapMeasurer(container, heights) {
  const pending = [], probe = document.createElement("div");
  probe.className = "ss-measure-row";
  function record(row, px) {
    heights[row] = Math.max(heights[row] || 0, px * 3 / 4);
  }
  function flush() {
    if (!pending.length) return;
    container.append(probe);
    // Mount a batch before reading any height, so all cells share a layout pass.
    for (const item of pending) {
      const height = item.node.offsetHeight;
      wrappedHeights.set(item.cell, {text: item.text, width: item.width, header: item.header, height});
      record(item.row, height);
    }
    pending.length = 0;
    probe.remove();
    probe.replaceChildren();
  }
  return {
    add(cell, text, row, width, header, value) {
      const cached = wrappedHeights.get(cell);
      if (cached?.text === text && cached.width === width && cached.header === header) {
        record(row, cached.height);
        return;
      }
      const node = measureCell(text, width, cell, header, value);
      probe.append(node);
      pending.push({cell, text, width, header, node, row});
      if (pending.length >= 512) flush();
    },
    flush,
  };
}

function measureSheet(sheet, value, display, container, header, range) {
  let lastRow = 0,
    lastCol = 0;
  const rows = new Set([0]),
    rowHeights = { ...sheet.rowHeights };
  const merges = (sheet.merges || []).map((range) => {
    const [a, b] = range.split(":").map(readAddress);
    return selectionBounds(a, b || a);
  });
  const mergedEnds = new Map(merges.map(m => [address(m.top, m.left), m.right]));
  const hiddenRows = new Set((sheet.hiddenRows || []).map((n) => n - 1));
  const hiddenCols = new Set((sheet.hiddenColumns || []).map((n) => n - 1));
  const widths = [
    ...Object.entries(sheet.columnWidths || {})
      .map(([col, w]) => [cellIndices(col + "1").column, clampAxisSize("column", w * 7 + 5)])
      .filter(([i]) => !hiddenCols.has(i)),
    ...Array.from(hiddenCols, i => [i, 0]),
  ];
  let measurer, columns;
  for (const key of Object.keys(sheet.cells)) {
    const { row, column } = cellIndices(key);
    rows.add(row);
    const cell = sheet.cells[key],
      style = cell.style;
    if ((style?.wrap || style?.fontSize > 14) && !sheet.rowHeights?.[row + 1] &&
        !hiddenCols.has(column) && !hiddenRows.has(row)) {
      const size = style.fontSize || 11;
      rowHeights[row + 1] = Math.max(rowHeights[row + 1] || 0, Math.ceil(size * 1.35 + 7));
      const text = style.wrap && display(key);
      if (text) {
        measurer ||= wrapMeasurer(container, rowHeights);
        columns ||= sizedAxis(COLS, defaultAxisSize.column, widths);
        const width = columns.offset((mergedEnds.get(key) ?? column) + 1) - columns.offset(column);
        const filtered = row + 1 === header && (!range || (column + 1 >= range.left && column + 1 <= range.right));
        measurer.add(cell, text, row + 1, width, filtered, value(sheet.id, key));
      }
    }
    lastRow = Math.max(lastRow, row);
    lastCol = Math.max(lastCol, column);
  }
  measurer?.flush();
  for (const area of merges) {
    lastRow = Math.max(lastRow, area.bottom);
    lastCol = Math.max(lastCol, area.right);
  }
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
    widths,
  };
}

export function sheetGeometry(sheet, value, settings, display, container) {
  const header = filterHeaderRow(settings);
  const range = settings.filterRange && workbookRange(settings.filterRange);
  let base = layoutCache.get(sheet);
  if (!base || base.value !== value || base.header !== header || base.filterRange !== settings.filterRange) {
    base = { ...measureSheet(sheet, value, display, container, header, range), value, header, filterRange: settings.filterRange };
    layoutCache.set(sheet, base);
  }
  const { dataRows, lastRow, lastCol, merges, hiddenRows, hiddenCols, rowHeights } = base;
  const filters = settings.filters || {};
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
    widths: base.widths,
    heights: [
      ...Object.entries(rowHeights).flatMap(([row, h]) => {
        const i = ranks ? ranks.get(Number(row) - 1) : Number(row) - 1;
        return i == null || hiddenRows.has(Number(row) - 1)
          ? []
          : [[i, clampAxisSize("row", (h * 4) / 3)]];
      }),
      ...(ranks ? [] : Array.from(hiddenRows, (i) => [i, 0])),
    ],
  };
}
