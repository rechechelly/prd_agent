import { adjacentFillEnd, fillExtent, fillPattern } from "../../../shared/table-fill.mjs";
import { address } from "./geometry";
import { checkSize, rowsBetween, forCells } from "./ranges";

export function adjacentSheetFillEnd(sheet, area, geo) {
  return adjacentFillEnd(area, geo.lastRow, (row, col) => {
    const cell = sheet.cells[address(row, col)];
    return cell?.formula || (cell?.value != null && cell.value !== "");
  }, row => !geo.hiddenRows.has(row) && geo.rank(row) != null);
}

export function fillCells(sheet, source, geo, direction, dest) {
  const bounds = dest ? fillExtent(source, dest) : { area: source, direction };
  const area = bounds.area;
  checkSize(
    (geo.rank(area.bottom) ?? area.bottom) - (geo.rank(area.top) ?? area.top) + 1,
    area.right - area.left + 1,
  );
  const pattern = fillPattern({
    source, rows: rowsBetween(geo, source), visibleRows: rowsBetween(geo, area),
    direction: bounds.direction, extend: !!dest, cellAt: (row, col) => sheet.cells[address(row, col)],
  });
  const cells = forCells(geo, area, (row, col) => {
    const fill = pattern(row, col);
    if (!fill) return;
    const style = fill.seed?.style ?? null;
    return fill.formula ? { formula: fill.formula, style } : { value: fill.seriesValue ?? fill.seed?.value ?? null, style };
  });
  return {
    area,
    cells: cells.flatMap((cell) =>
      sheet.cells[cell.address]?.style && cell.style
        ? [{ address: cell.address, style: null }, cell]
        : [cell],
    ),
  };
}
