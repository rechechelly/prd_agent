import { frozenAxis } from "./frozen-axis";

// Browsers cap the layout size of an element. Map that native range onto the
// whole sheet when the zoomed worksheet exceeds it.
export function gridScrollAxis(el, stage, direction) {
  const vertical = direction === "vertical";
  const position = vertical ? "scrollTop" : "scrollLeft";
  const viewportSize = vertical ? "clientHeight" : "clientWidth";
  const stageSize = vertical ? "offsetHeight" : "offsetWidth";
  const dimension = vertical ? "height" : "width";
  let extent = 0, saved;

  function metrics() {
    const viewport = el[viewportSize], nativeExtent = stage[stageSize];
    const max = Math.max(0, extent - viewport);
    const ratio = nativeExtent < extent && nativeExtent > viewport ? max / (nativeExtent - viewport) : 1;
    return { viewport, ratio, max };
  }
  function current({ ratio, max }) {
    const native = el[position];
    // Keep subpixel precision across a sequence of pinch events. A native
    // scroll or a change of scale invalidates the remembered position.
    return saved?.native === native && saved.ratio === ratio && saved.max === max
      ? saved.logical : Math.max(0, Math.min(native * ratio, max));
  }
  function scrollTo(offset) {
    const { ratio, max } = metrics();
    const logical = Math.max(0, Math.min(offset, max));
    el[position] = logical / ratio;
    saved = { logical, native: el[position], ratio, max };
  }
  return {
    resize(size) {
      if (extent === size) return;
      const previous = current(metrics());
      extent = size;
      stage.style[dimension] = size + "px";
      scrollTo(previous);
    },
    offset: () => current(metrics()),
    scrollTo,
    pane(axis, count, header) {
      const geometry = metrics(), scroll = current(geometry), native = el[position];
      const pane = frozenAxis(axis, count, scroll, geometry.viewport - header);
      if (native === scroll && geometry.ratio === 1) return pane;
      return {
        ...pane,
        span(first, last) {
          const rect = pane.span(first, last);
          if (geometry.ratio === 1) return { ...rect, from: rect.from + (native - scroll) };
          const start = rect.from - scroll;
          // Very large selections can exceed the CSS limit too. Retain a
          // viewport on either side so their borders stay outside the grid.
          const from = Math.min(Math.max(start, -geometry.viewport), geometry.viewport * 2);
          const end = Math.min(start + rect.size, geometry.viewport * 2);
          return {
            from: native + from,
            size: Math.max(0, end - from),
            clip: Math.max(0, rect.clip - (from - start)),
          };
        },
      };
    },
  };
}
