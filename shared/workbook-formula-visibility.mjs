import SSF from "ssf";
import { errorText } from "xlcalc";
import { cellIndices } from "./table-cells.mjs";
import { filterHeaderRow, rowFilter } from "./workbook-filters.mjs";
import { formatCellValue } from "./workbook-format.mjs";

// Reuse the grid's filter predicate, including comparisons against displayed
// dates and formatted numbers. Evaluate formulas in filter columns on demand.
function filterRowVisibility(sheet, manualRows, date1904, formulaValue) {
  if (!Object.keys(sheet.filters || {}).length) return;
  const header = filterHeaderRow(sheet);
  const bottom = sheet.filterRange
    ? Math.max(...sheet.filterRange.toUpperCase().replaceAll("$", "").split(":").map(key => cellIndices(key).row + 1))
    : Infinity;
  const read = (_, key) => sheet.cells[key]?.formula ? formulaValue(key) : sheet.cells[key]?.value ?? "";
  const display = key => formatCellValue(SSF.format, read(sheet.id, key), sheet.cells[key]?.style, date1904);
  const accepts = rowFilter(sheet, sheet.filters, read, display);
  const rows = { ...manualRows };
  const visited = new Set();
  for (const key of Object.keys(sheet.cells)) {
    const row = cellIndices(key).row + 1;
    if (row <= header || row > bottom || visited.has(row)) continue;
    visited.add(row);
    if (!accepts(row - 1)) rows[row] = { hidden: true };
  }
  return { filtered: true, rows };
}

export function applyRowVisibility(book, sheets, calculate) {
  for (const [i, sheet] of book.sheets.entries()) {
    if (sheet.hiddenRows?.length)
      sheets[i].rows = Object.fromEntries(sheet.hiddenRows.map(row => [row, { hidden: true, filteredOut: false }]));
  }
  let beforeFiltering;
  const layouts = book.sheets.map((sheet, index) => filterRowVisibility(sheet, sheets[index].rows, book.date1904, key => {
    beforeFiltering ??= calculate();
    const result = beforeFiltering.get(sheet.name)?.[key]?.value;
    return result?.error ? errorText(result.error) : result ?? "";
  }));
  layouts.forEach((layout, i) => Object.assign(sheets[i], layout));
}
