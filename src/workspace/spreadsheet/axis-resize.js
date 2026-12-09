import { address, clampAxisSize, defaultAxisSize } from "./geometry";
import { measureCell } from "./cell-format";

function filterHeading(geo, row, column) {
  return row + 1 === geo.filterHeaderRow && column >= geo.filterFirstColumn && column <= geo.filterLastColumn;
}

function fitColumn(view, column, family) {
  const { sheet, geo, display } = view;
  const ctx = document.createElement("canvas").getContext("2d");
  const merged = geo.merges.filter(m => m.left <= column && column <= m.right)
    .sort((a, b) => a.top - b.top);
  const maxWidth = clampAxisSize("column", Infinity);
  let width = 0, m = 0, previousFont;
  for (const row of geo.dataRows) {
    if (geo.hiddenRows.has(row) || geo.rank(row) == null) continue;
    while (m < merged.length && merged[m].bottom < row) m++;
    const area = merged[m];
    if (area && area.top <= row && !(area.top === row && area.left === area.right)) continue;
    const key = address(row, column), cell = sheet.cells[key];
    if (!cell || (cell.value == null && !cell.formula && !cell.excelError)) continue;
    const text = String(display(key));
    if (!text) continue;
    const style = cell.style || {};
    const font = (style.italic ? "italic " : "") + (style.bold ? "bold " : "") +
      (style.fontSize || 11) + "pt " + (style.fontFamily || family);
    if (font !== previousFont) ctx.font = previousFont = font;
    const padding = 16 + (style.indent || 0) * 12 + (filterHeading(geo, row, column) ? 17 : 0);
    for (const line of text.split(/\r?\n/))
      width = Math.max(width, Math.ceil(ctx.measureText(line).width + padding));
    if (width >= maxWidth) break;
  }
  return clampAxisSize("column", width || defaultAxisSize.column);
}

function fitRow(view, row, widths, container) {
  const { sheet, geo, display } = view;
  const probe = document.createElement("div");
  probe.className = "ss-measure-row";
  const merged = geo.merges.filter(m => m.top <= row && row <= m.bottom).sort((a, b) => a.left - b.left);
  let m = 0;
  for (let column = 0; column <= geo.lastCol; column++) {
    if (geo.hiddenCols.has(column)) continue;
    while (m < merged.length && merged[m].right < column) m++;
    const area = merged[m];
    const inMerge = area && area.left <= column;
    if (inMerge && !(area.left === column && area.top === area.bottom)) continue;
    const key = address(row, column), cell = sheet.cells[key];
    if (!cell || (cell.value == null && !cell.formula && !cell.excelError)) continue;
    const text = display(key);
    if (!text) continue;
    const width = widths.offset((inMerge ? area.right : column) + 1) - widths.offset(column);
    probe.append(measureCell(text, width, cell, filterHeading(geo, row, column), view.value(sheet.id, key)));
  }
  if (!probe.childElementCount) return defaultAxisSize.row;
  container.append(probe);
  // All sizing happens in one layout pass using the same font and wrapping as the sheet.
  const height = probe.offsetHeight;
  probe.remove();
  return clampAxisSize("row", height);
}

export function installAxisResize(el, current, preview, save, signal) {
  let drag, lastClick;
  const options = { capture: true, signal };
  function edge(e, state) {
    const head = e.target.closest(".ss-col, .ss-row");
    if (!head || !state) return;
    const column = head.hasAttribute("data-column"), axis = column ? "column" : "row";
    const rect = head.getBoundingClientRect(), pos = column ? e.clientX : e.clientY;
    const gridAxis = column ? state.w : state.h, geo = state.view.geo;
    const end = column ? rect.right : rect.bottom, start = column ? rect.left : rect.top;
    const hit = Math.min(5 * state.zoom, (end - start) / 3);
    let owner = head;
    if (end - pos > hit) {
      // At a frozen seam the header visibly to the left/above may be many indexes away.
      const previous = document.elementFromPoint(e.clientX - (column ? hit : 0),
        e.clientY - (column ? 0 : hit))?.closest(column ? ".ss-col" : ".ss-row");
      if (!previous || previous === head || !el.contains(previous)) return;
      const edge = previous.getBoundingClientRect();
      if (Math.abs(pos - (column ? edge.right : edge.bottom)) > hit) return;
      owner = previous;
    }
    const index = column ? Number(owner.dataset.column) : geo.rank(Number(owner.dataset.row));
    return { axis, index, physical: column ? index : geo.physical(index), pos, size: gridAxis.size(index) };
  }
  function consume(e) { e.preventDefault(); e.stopImmediatePropagation(); }
  function end() {
    if (!drag) return;
    const id = drag.pointer;
    drag = null;
    delete el.dataset.resizing;
    preview(null);
    if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
  }
  function cancel() { lastClick = null; end(); }
  function measure(axis, physical, state) {
    const container = el.parentElement;
    if (axis === "row") return fitRow(state.view, physical, state.w, container);
    return fitColumn(state.view, physical, getComputedStyle(el).getPropertyValue("--ss-cell-family"));
  }
  function draggedSize(e) {
    const delta = (drag.axis === "column" ? e.clientX : e.clientY) - drag.pos;
    if (Math.abs(delta) > 2) drag.moved = true;
    return drag.moved ? clampAxisSize(drag.axis, drag.size + delta / drag.zoom) : drag.size;
  }
  el.addEventListener("pointerdown", e => {
    if (drag) { consume(e); return; }
    const state = current(), hit = e.button === 0 && edge(e, state);
    if (!hit) { lastClick = null; return; }
    consume(e);
    if (!state.editing && !el.parentElement.querySelector(".ss-formula input:focus"))
      el.focus({preventScroll: true});
    drag = { ...hit, pointer: e.pointerId, zoom: state.zoom, pixels: hit.size };
    el.dataset.resizing = hit.axis;
    el.setPointerCapture(e.pointerId);
  }, options);
  el.addEventListener("pointermove", e => {
    if (drag?.pointer !== e.pointerId) return;
    consume(e);
    const pixels = draggedSize(e);
    if (pixels === drag.pixels) return;
    drag.pixels = pixels;
    preview(drag);
  }, options);
  el.addEventListener("pointerup", e => {
    if (drag?.pointer !== e.pointerId) return;
    consume(e);
    const pixels = draggedSize(e), { axis, physical, size, moved } = drag;
    const state = current(), sheet = state.view.sheet;
    end();
    if (moved) {
      lastClick = null;
      if (pixels !== size) save(axis, physical, pixels);
    } else if (lastClick?.sheet === sheet && lastClick.axis === axis && lastClick.index === physical &&
        e.timeStamp - lastClick.time < 450) {
      lastClick = null;
      const fitted = measure(axis, physical, state);
      if (fitted !== size) save(axis, physical, fitted);
    } else lastClick = {sheet, axis, index: physical, time: e.timeStamp};
  }, options);
  for (const type of ["pointercancel", "lostpointercapture"]) el.addEventListener(type, e => {
    if (drag?.pointer === e.pointerId) { consume(e); cancel(); }
  }, options);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && drag) { consume(e); cancel(); }
  }, options);
  window.addEventListener("blur", cancel, {signal});
  return cancel;
}
