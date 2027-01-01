import { diffArrays } from "diff";

// Keep the original hunk boundaries for existing, partially reviewed edits.
// A deterministic budget also makes stored Keep/Undo choices safe on reload.
const limit = 1024;
function exact(left, right) {
  if (Math.abs(left.length - right.length) <= limit)
    return diffArrays(left, right, { maxEditLength: limit });
}

// Patience diff. Match distinct lines in source order, even when other
// sections moved. Within a repetitive gap, pair identical lines by occurrence.
function anchors(left, right, repeated) {
  const positions = new Map();
  for (let j = 0; j < right.length; j++) {
    const line = right[j];
    if (!positions.has(line)) positions.set(line, { at: [], used: 0, count: 0 });
    positions.get(line).at.push(j);
  }
  for (const line of left) {
    const match = positions.get(line);
    if (match) match.count++;
  }
  const tails = [];
  for (let i = 0; i < left.length; i++) {
    const match = positions.get(left[i]);
    if (!match || (!repeated && (match.at.length !== 1 || match.count !== 1))) continue;
    const j = match.at[match.used++];
    if (j === undefined) continue;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (tails[mid].j < j) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = { i, j, prev: tails[lo - 1] };
  }
  const pairs = [];
  for (let p = tails.at(-1); p; p = p.prev) pairs.push(p);
  return pairs.reverse();
}

// Bound the expensive comparison per gap, never discard matches elsewhere.
export function sourceDiff(left, right) {
  const parts = exact(left, right);
  if (parts) return parts;
  const result = [];
  function unchanged(line) {
    const last = result.at(-1);
    if (last && !last.added && !last.removed) last.value.push(line);
    else result.push({ value: [line] });
  }
  function compare(a, b, depth) {
    let start = 0, endA = a.length, endB = b.length;
    while (start < endA && start < endB && a[start] === b[start]) unchanged(a[start++]);
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    const x = a.slice(start, endA), y = b.slice(start, endB);
    const local = depth > 0 && x.length && y.length && exact(x, y);
    if (local) {
      for (const part of local) result.push(part);
    } else if (x.length && y.length && depth < 2) {
      let from = 0, to = 0;
      const unique = depth === 0 ? anchors(x, y, false) : [];
      const matches = unique.length ? unique : anchors(x, y, true);
      for (const { i, j } of matches) {
        if (i !== from || j !== to) compare(x.slice(from, i), y.slice(to, j), depth + 1);
        unchanged(x[i]);
        from = i + 1;
        to = j + 1;
      }
      if (matches.length) compare(x.slice(from), y.slice(to), depth + 1);
      else result.push({ removed: true, value: x }, { added: true, value: y });
    } else {
      if (x.length) result.push({ removed: true, value: x });
      if (y.length) result.push({ added: true, value: y });
    }
    for (let i = endA; i < a.length; i++) unchanged(a[i]);
  }
  compare(left, right, 0);
  return result;
}
