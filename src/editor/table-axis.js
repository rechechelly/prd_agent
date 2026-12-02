// Keep whole merged cells inside the selected band, even when they cross an interior column or row.
export function axisRange(map, rows, anchor, head) {
  let from = Math.min(anchor, head), to = Math.max(anchor, head);
  const count = rows ? map.height : map.width;
  const length = rows ? map.width : map.height;
  const offset = (band, cross) => rows ? band * map.width + cross : cross * map.width + band;
  const crosses = boundary => {
    for (let i = 0; i < length; i++)
      if (map.map[offset(boundary - 1, i)] === map.map[offset(boundary, i)]) return true;
    return false;
  };
  while (from > 0 && crosses(from)) from--;
  while (to + 1 < count && crosses(to + 1)) to++;
  const first = map.map[offset(from, 0)], last = map.map[offset(to, length - 1)];
  return head < anchor ? { from, to, first:last, last:first } : { from, to, first, last };
}

export function axisIndexAt(bands, coordinate, rows) {
  let lo = 0, hi = bands.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const rect = bands[mid].getBoundingClientRect();
    if (coordinate < (rows ? rect.bottom : rect.right)) hi = mid;
    else lo = mid + 1;
  }
  return bands.length ? lo : -1;
}
