// A frozen band and a scrolling band share one virtual axis and one hit test.
export function frozenAxis(axis, count, scroll, viewport) {
  const freeze = Math.min(count || 0, axis.count, axis.index(Math.max(0, viewport - 32)));
  const seam = axis.offset(freeze);
  const start = Math.max(freeze, axis.index(scroll + seam));
  const end = axis.index(scroll + viewport);
  const indexes = [];
  for (let i = 0; i < freeze; i++) if (axis.size(i)) indexes.push(i);
  for (let i = start; i <= end; i++) if (axis.size(i)) indexes.push(i);
  return {
    indexes,
    freeze,
    seam,
    index: (pixel) => axis.index(pixel < seam ? pixel : pixel + scroll),
    span(first, last) {
      const pinned = first < freeze;
      const from = axis.offset(first) + (pinned ? scroll : 0);
      const end = Math.max(
        pinned ? scroll + axis.offset(Math.min(last + 1, freeze)) : from,
        last >= freeze ? axis.offset(last + 1) : from,
      );
      const clip = pinned ? 0 : Math.max(0, scroll + seam - from);
      return { from, size: end - from, clip };
    },
  };
}
