import { diffArrays } from "diff";

// Coordinates of both variants refer to the same base sequence.
function changes(base, variant, key, side) {
  const parts = diffArrays(base.map(key), variant.map(key), { maxEditLength: 400 });
  if (!parts) return [{ from: 0, to: base.length, items: variant, side }];
  const result = [];
  let from = 0, at = 0, edit;
  for (const part of parts) {
    if (!part.added && !part.removed) {
      edit = null;
      from += part.count;
      at += part.count;
      continue;
    }
    if (!edit) {
      edit = { from, to: from, items: [], side };
      result.push(edit);
    }
    if (part.removed) {
      from += part.count;
      edit.to = from;
    } else {
      edit.items = variant.slice(at, at + part.count);
      at += part.count;
    }
  }
  return result;
}

function variant(base, from, to, edits) {
  const result = [];
  let start = from;
  for (const edit of edits) {
    for (let i = start; i < edit.from; i++) result.push(base[i]);
    for (const item of edit.items) result.push(item);
    start = edit.to;
  }
  return result.concat(base.slice(start, to));
}

export function mergeRegions(base, current, proposal, key) {
  const edits = [...changes(base, current, key, "current"), ...changes(base, proposal, key, "proposal")]
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const regions = [];
  let at = 0;
  for (let i = 0; i < edits.length;) {
    const first = edits[i++], from = first.from;
    let to = first.to;
    const group = [first];
    while (i < edits.length && (edits[i].from < to ||
      (from === to && edits[i].from === from && edits[i].to === from))) {
      to = Math.max(to, edits[i].to);
      group.push(edits[i++]);
    }
    if (at < from) regions.push({ unchanged: base.slice(at, from) });
    const original = base.slice(from, to);
    regions.push({
      base: original,
      current: variant(base, from, to, group.filter(edit => edit.side === "current")),
      proposal: variant(base, from, to, group.filter(edit => edit.side === "proposal")),
    });
    at = to;
  }
  if (at < base.length) regions.push({ unchanged: base.slice(at) });
  return regions;
}
