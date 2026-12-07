import { translateFormula } from "./workbook-formulas.mjs";

// Rectangles here use inclusive, zero-based grid coordinates.
export function fillExtent(source, point) {
  const top = Math.min(source.top, point.row), bottom = Math.max(source.bottom, point.row);
  const left = Math.min(source.left, point.column), right = Math.max(source.right, point.column);
  if (source.top - top + bottom - source.bottom >= source.left - left + right - source.right) {
    return { area: { ...source, top, bottom }, direction: "down" };
  }
  return { area: { ...source, left, right }, direction: "right" };
}

export function fillEndpoint(source, point) {
  const { area } = fillExtent(source, point);
  return {
    row: Math.max(area.top, Math.min(point.row, area.bottom)),
    column: Math.max(area.left, Math.min(point.column, area.right)),
  };
}

export function adjacentFillEnd(area, lastRow, occupied, visible = () => true) {
  if (!area.left) return;
  let bottom = area.bottom;
  for (let row = bottom + 1; row <= lastRow && occupied(row, area.left - 1); row++) {
    if (visible(row)) bottom = row;
  }
  if (bottom > area.bottom) return { row: bottom, column: area.right };
}

function numericSeries(values) {
  const step = values[1] - values[0];
  if (values.length >= 2 && values.every((value, i) => typeof value === "number" &&
      Math.abs(value - (values[0] + step * i)) <= 1e-10 * Math.max(1, Math.abs(value)))) {
    return { start: values[0], step };
  }
}

// Visible rows determine the pattern index; formula references move by physical coordinates.
export function fillPattern({source, rows, visibleRows, direction, extend, cellAt}) {
  const down = direction === "down";
  const rank = new Map(visibleRows.map((r, i) => [r, i]));
  const first = rank.get(rows[0]), width = source.right - source.left + 1, series = new Map();
  const mod = (n, k) => ((n % k) + k) % k;
  return (row, col) => {
    if (extend && row >= source.top && row <= source.bottom && col >= source.left && col <= source.right) return;
    const offset = down ? rank.get(row) - first : col - source.left;
    const r = down ? rows[extend ? mod(offset, rows.length) : 0] : row;
    const c = down ? col : source.left + (extend ? mod(offset, width) : 0);
    if (r === row && c === col) return;
    const seed = cellAt(r, c);
    if (seed?.formula) return { seed, formula: translateFormula(seed.formula, row - r, col - c) };
    if (extend) {
      const lane = down ? col : row;
      if (!series.has(lane)) {
        const seeds = down ? rows.map(i => cellAt(i, col)) :
          Array.from({ length: width }, (_, i) => cellAt(row, source.left + i));
        series.set(lane, numericSeries(seeds.map(cell => cell?.formula ? undefined : cell?.value)));
      }
      const line = series.get(lane);
      if (line) return { seed, seriesValue: line.start + line.step * offset };
    }
    return { seed };
  };
}
