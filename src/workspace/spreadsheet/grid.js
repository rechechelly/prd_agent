import { ui } from "../../i18n.js";
import { reviewButtons, placeReviewButtons } from "../../editor/review-actions";
import { address, columnName, defaultAxisSize, limit, ROWS, COLS, resizedAxis, sizedAxis, selectionBounds } from "./geometry";
import { installAxisResize } from "./axis-resize";
import { gridScrollAxis } from "./scroll-axis";
import { fillEndpoint, fillExtent } from "../../../shared/table-fill.mjs";
import { paintCell } from "./cell-format";
import { createFillPreview } from "../../editor/fill-preview";
import { markedSheetText, revealSheetMark } from "./sheet-search";

const gutter = 48,
  heading = 29;
export function createGrid(el, events, readOnly) {
  const stage = document.createElement("div"),
    layer = document.createElement("div"),
    edit = document.createElement("input"),
    handle = document.createElement("div");
  stage.className = "ss-stage";
  stage.style.overflow = "clip";
  layer.className = "ss-layer";
  edit.className = "ss-editor";
  edit.hidden = true;
  edit.setAttribute("aria-label", ui("编辑单元格"));
  edit.spellcheck = false;
  el.tabIndex = 0;
  el.setAttribute("role", "grid");
  el.setAttribute("aria-multiselectable", "true");
  el.setAttribute("aria-description", ui("按住 Ctrl 或 Command 可追加不相邻的选区"));
  el.setAttribute("aria-label", ui("工作表网格"));
  el.setAttribute("aria-readonly", String(readOnly));
  handle.className = "tableFillHandle ss-handle";
  handle.dataset.fill = "";
  handle.title = ui("拖动填充，或双击按左列向下填充");
  handle.textContent = "+";
  handle.hidden = true;
  handle.ondblclick = e => { e.preventDefault(); events.autoFill(); };
  stage.append(layer, edit);
  if (!readOnly) stage.append(handle);
  el.append(stage);
  const scrollX = gridScrollAxis(el, stage, "horizontal"), scrollY = gridScrollAxis(el, stage, "vertical");
  const valuePreview = createFillPreview();
  let view,
    h,
    w,
    baseH,
    baseW,
    resizing,
    zoom = 1,
    rowCount = 100,
    colCount = 26,
    frame,
    drag,
    lastCell,
    editing,
    references = [];
  const stop = new AbortController(),
    signal = stop.signal;
  function previewSize(change) {
    resizing = change;
    h = change?.axis === "row" ? resizedAxis(baseH, change.index, change.pixels) : baseH;
    w = change?.axis === "column" ? resizedAxis(baseW, change.index, change.pixels) : baseW;
    scrollX.resize(gutter + w.offset(colCount));
    scrollY.resize(heading + h.offset(rowCount));
  }
  const cancelResize = readOnly ? null : installAxisResize(el, () => view && !drag && {h, w, view, editing, zoom},
    change => { previewSize(change); draw(); }, events.resize, signal);
  function layout() {
    const { geo, a, b } = view;
    rowCount =
      geo.visible?.length ?? Math.min(ROWS, Math.max(100, rowCount, geo.lastRow + 15, a.row + 5, b.row + 5));
    colCount = Math.min(COLS, Math.max(colCount, geo.lastCol + 5, a.column + 3, b.column + 3));
    baseH = sizedAxis(rowCount, defaultAxisSize.row, geo.heights);
    baseW = sizedAxis(colCount, defaultAxisSize.column, geo.widths);
    previewSize(resizing);
    el.setAttribute("aria-rowcount", String(geo.visible ? geo.lastRow + 1 : rowCount));
    el.setAttribute("aria-colcount", String(colCount));
  }
  function place(node, x, y, width, height) {
    Object.assign(node.style, { left: x + "px", top: y + "px", width: width + "px", height: height + "px" });
  }
  function growToFit(left, top) {
    const extraWidth = left + el.clientWidth + 20 - gutter - w.offset(colCount);
    const extraHeight = top + el.clientHeight + 20 - heading - h.offset(rowCount);
    const growCols = extraWidth >= 0 && colCount < COLS;
    const growRows = extraHeight >= 0 && rowCount < ROWS && !view.geo.visible;
    if (growCols) colCount = Math.min(COLS, colCount + Math.max(16, Math.ceil(extraWidth / 116)));
    if (growRows) rowCount = Math.min(ROWS, rowCount + Math.max(100, Math.ceil(extraHeight / 29)));
    if (growCols || growRows) layout();
  }
  function cellClientRect(column, rank, bounds, horizontal, vertical) {
    const x = gutter + w.offset(column) - (column < horizontal.freeze ? 0 : scrollX.offset());
    const y = heading + h.offset(rank) - (rank < vertical.freeze ? 0 : scrollY.offset());
    const left = bounds.left + x * zoom, top = bounds.top + y * zoom;
    return { left, top, right: left + w.size(column) * zoom, bottom: top + h.size(rank) * zoom };
  }
  let activePart;
  const review = events.decidePart && reviewButtons(keep => activePart && events.decidePart(activePart, keep));
  if (review) {
    review.classList.add("floating-review");
    review.hidden = true;
    el.after(review);
  }
  function render() {
    frame = 0;
    if (!view) return;
    const { sheet, geo, a, b, display, searchHits, searchHit } = view;
    const area = selectionBounds(a, b),
      nodes = document.createDocumentFragment();
    let activeLabel;
    growToFit(scrollX.offset(), scrollY.offset());
    const x0 = el.scrollLeft,
      y0 = el.scrollTop;
    const { horizontal, vertical } = panes();
    function rectBox(cls, text, left, right, top, bottom) {
      const x = horizontal.span(left, right),
        y = vertical.span(top, bottom);
      const node = box(cls, text, gutter + x.from, heading + y.from, x.size, y.size);
      if (x.clip || y.clip) node.style.clipPath = `inset(${y.clip}px 0 0 ${x.clip}px)`;
      return node;
    }
    function box(cls, text, x, y, width, height) {
      const e = document.createElement("div");
      e.className = cls;
      e.textContent = text;
      place(e, x, y, width, height);
      nodes.append(e);
      return e;
    }
    const visibleMerges = geo.merges.filter(
      (m) =>
        vertical.indexes.some((i) => m.top <= geo.physical(i) && m.bottom >= geo.physical(i)) &&
        horizontal.indexes.some((c) => m.left <= c && m.right >= c),
    );
    function cellAt(row, column, topRank, endRank, endColumn) {
      if (w.offset(endColumn + 1) === w.offset(column) || h.offset(endRank + 1) === h.offset(topRank)) return;
      const key = address(row, column),
        style = sheet.cells[key]?.style;
      const cell = rectBox("ss-cell", display(key), column, endColumn, topRank, endRank);
      cell.dataset.cell = key;
      const hits = searchHits.get(key);
      if (hits?.length && !hits[0].inFormulaBar) {
        const label = markedSheetText(cell.textContent, hits, searchHit);
        cell.replaceChildren(label);
        if (searchHit?.key === key) activeLabel = label;
      }
      if (row + 1 === geo.filterHeaderRow && column >= geo.filterFirstColumn && column <= geo.filterLastColumn &&
          !editing && !references.length) {
        const filter = document.createElement("button");
        filter.type = "button";
        filter.dataset.filterColumn = column;
        filter.className = "ss-header-filter";
        filter.setAttribute("aria-label", ui("筛选 ") + columnName(column) + ui(" 列"));
        filter.setAttribute("aria-pressed", Object.hasOwn(view.filters, columnName(column)));
        filter.textContent = "▾";
        filter.onclick = (e) => {
          e.stopPropagation();
          events.filter(column);
        };
        cell.append(filter);
      }
      cell.id = view.uid + "-" + key;
      cell.setAttribute("role", "gridcell");
      cell.setAttribute("aria-rowindex", String(row + 1));
      cell.setAttribute("aria-colindex", String(column + 1));
      const selected = view.areas.some(
        (rect) =>
          (rect.axis === "column" || (rect.top <= row && rect.bottom >= row)) &&
          (rect.axis === "row" || (rect.left <= column && rect.right >= column)),
      );
      cell.setAttribute("aria-selected", String(selected));
      const proposal = view.proposals?.get(key);
      const shownStyle = proposal ? proposal.style : style;
      paintCell(cell, shownStyle, proposal ? proposal.value : view.value(sheet.id, key));
      const delta = view.reviewDelta?.(sheet, row, column);
      if (delta) {
        cell.dataset.inlineDelta = delta.kind;
        cell.dataset.reviewPart = delta.part;
        if (delta.removed !== undefined) cell.prepend(String(delta.removed));
      }
      if (proposal) {
        const before = cell.textContent,
          added = document.createElement("ins");
        added.textContent = proposal.display;
        if (shownStyle?.color) added.style.color = shownStyle.color;
        if (shownStyle?.background) added.style.backgroundColor = shownStyle.background;
        cell.classList.add("ss-proposed");
        cell.title = proposal.raw;
        cell.replaceChildren(added);
        if (before && before !== proposal.display) {
          const removed = document.createElement("del");
          removed.textContent = before;
          cell.append(removed);
        }
      }
    }
    for (const m of visibleMerges) {
      const topRank = geo.rank(m.top);
      if (topRank != null) cellAt(m.top, m.left, topRank, geo.rank(m.bottom) ?? topRank, m.right);
    }
    for (const i of vertical.indexes) {
      const row = geo.physical(i),
        top = heading + vertical.span(i, i).from;
      const merged = visibleMerges.filter((m) => m.top <= row && m.bottom >= row);
      for (const c of horizontal.indexes)
        if (!merged.some((m) => m.left <= c && m.right >= c)) cellAt(row, c, i, i, c);
      const rowhead = box("ss-head ss-row", String(row + 1), x0, top, gutter, h.size(i));
      rowhead.setAttribute("role", "rowheader");
      const rowDelta = view.reviewDelta?.(sheet, row, null);
      if (rowDelta) Object.assign(rowhead.dataset, {inlineDelta:rowDelta.kind, reviewPart:rowDelta.part});
      rowhead.dataset.row = row;
      if (!readOnly) rowhead.classList.toggle("ss-has-leading-edge", i > 0);
      if (i < vertical.freeze) rowhead.classList.add("ss-pinned-head");
      rowhead.classList.toggle(
        "ss-axis-selected",
        view.areas.some((r) => r.axis === "row" && r.top <= row && r.bottom >= row),
      );
    }
    for (const c of horizontal.indexes) {
      const col = columnName(c),
        filtered = Object.hasOwn(view.filters, col);
      const node = box(
        "ss-head ss-col",
        col + (filtered ? " ▾" : ""),
        gutter + horizontal.span(c, c).from,
        y0,
        w.size(c),
        heading,
      );
      node.setAttribute("role", "columnheader");
      const columnDelta = view.reviewDelta?.(sheet, null, c);
      if (columnDelta) Object.assign(node.dataset, {inlineDelta:columnDelta.kind, reviewPart:columnDelta.part});
      node.dataset.column = c;
      if (!readOnly) node.classList.toggle("ss-has-leading-edge", c > 0);
      if (c < horizontal.freeze) node.classList.add("ss-pinned-head");
      node.classList.toggle(
        "ss-axis-selected",
        view.areas.some((r) => r.axis === "column" && r.left <= c && r.right >= c),
      );
      if (filtered) node.classList.add("ss-filtered");
    }
    const corner = box("ss-head ss-corner", "◢", x0, y0, gutter, heading);
    corner.title = ui("选择数据区域");
    corner.dataset.corner = "";
    valuePreview.hide();
    if (drag?.kind === "fill" && drag.to) {
      const { area: preview } = fillExtent(area, drag.to),
        top = geo.rank(preview.top),
        bottom = geo.rank(preview.bottom);
      const outside = drag.to.row < area.top || drag.to.row > area.bottom ||
        drag.to.column < area.left || drag.to.column > area.right;
      if (outside && top != null && bottom != null) {
        const key = address(drag.to.row, drag.to.column);
        if (drag.previewKey !== key) {
          drag.previewKey = key;
          try { drag.result = events.previewFill(drag.to); }
          catch (error) { drag.result = { ...fillEndpoint(area, drag.to), value: error.message }; }
        }
        if (drag.result) {
          rectBox("tableFillRange ss-fill-preview", "", preview.left, preview.right, top, bottom);
          const end = drag.result, bounds = el.getBoundingClientRect();
          const rect = cellClientRect(end.column, geo.rank(end.row), bounds, horizontal, vertical);
          valuePreview.show(end.value, rect, bounds);
        }
      }
    }
    handle.hidden = true;
    for (const [i, rect] of view.areas.entries()) {
      const topRank = geo.rank(rect.top),
        bottomRank = geo.rank(rect.bottom);
      if (topRank == null || bottomRank == null) continue;
      const right = rect.axis === "row" ? colCount - 1 : rect.right;
      const bottom = rect.axis === "column" ? rowCount - 1 : bottomRank;
      const active = i === view.areas.length - 1;
      rectBox(active ? "ss-outline" : "ss-outline ss-secondary", "", rect.left, right, topRank, bottom);
      if (!readOnly && !editing && !references.length && !rect.axis && view.areas.length === 1) {
        const x = horizontal.span(right, right),
          y = vertical.span(bottom, bottom);
        if (x.clip >= x.size || y.clip >= y.size) continue;
        handle.style.left = gutter + x.from + x.size + "px";
        handle.style.top = heading + y.from + y.size + "px";
        handle.hidden = false;
      }
    }
    for (const ref of references) {
      if (ref.sheet && ref.sheet.toLowerCase() !== sheet.name.toLowerCase()) continue;
      const top = geo.rank(ref.top - 1),
        bottom = geo.rank(ref.bottom - 1);
      if (top == null || bottom == null) continue;
      const mark = rectBox("ss-formula-ref", "", ref.left - 1, ref.right - 1, top, bottom);
      mark.style.color = ref.color;
    }
    el.setAttribute("aria-activedescendant", view.uid + "-" + address(a.row, a.column));
    layer.replaceChildren(nodes);
    revealSheetMark(activeLabel, zoom);
    if (editing) {
      const rank = geo.rank(editing.row);
      if (rank != null) {
        edit.style.left = gutter + horizontal.span(editing.column, editing.column).from + "px";
        edit.style.top = heading + vertical.span(rank, rank).from + "px";
        edit.style.width = Math.max(100, w.size(editing.column)) + "px";
        edit.style.height = h.size(rank) + "px";
      }
    }
    if (review) {
      const bounds = el.getBoundingClientRect();
      const selected = layer.querySelector('[data-cell="' + address(a.row,a.column) + '"][data-review-part]');
      const anchor = selected || [...layer.querySelectorAll("[data-review-part]")].find(node => {
        const r = node.getBoundingClientRect();
        return r.left < bounds.right && r.right > bounds.left && r.top < bounds.bottom && r.bottom > bounds.top;
      });
      activePart = anchor?.dataset.reviewPart;
      review.title = activePart === "structure" ? ui("行列结构及关联修改") : anchor?.dataset.cell || "";
      placeReviewButtons(review, anchor?.getBoundingClientRect(), bounds);
    }
    events.positionTools();
  }
  const draw = () => {
    if (!frame) frame = requestAnimationFrame(render);
  };
  function panes() {
    const freeze = view.sheet.freeze;
    const rows =
      freeze?.rows && view.geo.visible
        ? view.geo.visible.findIndex((row) => row >= freeze.rows)
        : freeze?.rows || 0;
    return {
      horizontal: scrollX.pane(w, freeze?.columns, gutter),
      vertical: scrollY.pane(h, rows < 0 ? view.geo.visible.length : rows, heading),
    };
  }
  function point(event) {
    const rect = el.getBoundingClientRect();
    const cx = limit((event.clientX - rect.left) / zoom - gutter, 0, Math.max(0, el.clientWidth - gutter - 1));
    const cy = limit((event.clientY - rect.top) / zoom - heading, 0, Math.max(0, el.clientHeight - heading - 1));
    const { horizontal, vertical } = panes();
    return { row: view.geo.physical(vertical.index(cy)), column: horizontal.index(cx) };
  }
  function setZoom(factor, anchor) {
    if (!Number.isFinite(factor) || factor <= 0 || factor === zoom) return;
    cancelResize?.();
    const bounds = el.getBoundingClientRect();
    const x = Number.isFinite(anchor?.clientX) ? limit(anchor.clientX - bounds.left, 0, bounds.width) : bounds.width / 2;
    const y = Number.isFinite(anchor?.clientY) ? limit(anchor.clientY - bounds.top, 0, bounds.height) : bounds.height / 2;
    lastCell = null;
    if (drag) cancelDrag();
    const previous = zoom, before = view && panes();
    const oldLeft = scrollX.offset(), oldTop = scrollY.offset();
    zoom = factor;
    el.style.zoom = String(factor);
    if (before) {
      const after = panes();
      // Over a header or frozen cell, anchor the nearest edge of the scrolling pane.
      const offset = (pixel, header, oldBand, newBand) =>
        Math.max(pixel / previous, header + oldBand.seam) - Math.max(pixel / zoom, header + newBand.seam);
      const left = oldLeft + offset(x, gutter, before.horizontal, after.horizontal);
      const top = oldTop + offset(y, heading, before.vertical, after.vertical);
      growToFit(left, top);
      scrollX.scrollTo(left);
      scrollY.scrollTo(top);
    }
    draw();
  }
  el.addEventListener("scroll", draw, { signal });
  const size = new ResizeObserver(draw);
  size.observe(el);
  el.addEventListener(
    "pointerdown",
    (e) => {
      if (!view || e.button !== 0 || e.target === edit || e.target.closest("[data-filter-column]")) return;
      events.hideTools();
      e.preventDefault();
      const target = e.target,
        p = point(e);
      if (target.dataset.cell) {
        const [row, column] = [
          Number(target.getAttribute("aria-rowindex")) - 1,
          Number(target.getAttribute("aria-colindex")) - 1,
        ];
        p.row = row;
        p.column = column;
      }
      if (target.dataset.cell && events.beginReference(p)) {
        drag = { kind: "reference" };
        el.setPointerCapture(e.pointerId);
        return;
      }
      if (events.pickingSheet()) return;
      if (editing) finish(true);
      el.focus({ preventScroll: true });
      if (target.hasAttribute("data-corner")) {
        events.selectAll();
        return;
      }
      const add = e.ctrlKey || e.metaKey;
      const keep = add ? view.areas : e.shiftKey ? view.areas.slice(0, -1) : [];
      if (target.hasAttribute("data-fill")) {
        drag = { kind: "fill", x:e.clientX, y:e.clientY };
      } else if (target.hasAttribute("data-row")) {
        drag = { kind: "row", start: e.shiftKey && !add ? view.a : p, keep };
        events.axis("row", drag.start.row, p.row, keep);
      } else if (target.hasAttribute("data-column")) {
        drag = { kind: "column", start: e.shiftKey && !add ? view.a : p, keep };
        events.axis("column", drag.start.column, p.column, keep);
      } else {
        const secondClick = !readOnly && !add && !e.shiftKey &&
          lastCell?.address === address(p.row, p.column) && e.timeStamp - lastCell.time < 380;
        lastCell = null;
        drag = { kind: "cells", start: e.shiftKey && !add ? view.a : p, keep, secondClick };
        events.select(drag.start, p, undefined, keep);
      }
      (drag.kind === "fill" ? handle : el).setPointerCapture(e.pointerId);
    },
    { signal },
  );
  el.addEventListener(
    "pointermove",
    (e) => {
      if (!drag) return;
      if (drag.kind === "fill" && !drag.to && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
      const rect = el.getBoundingClientRect();
      if (e.clientY > rect.bottom - 12) scrollY.scrollTo(scrollY.offset() + 20);
      if (e.clientY < rect.top + heading * zoom) scrollY.scrollTo(scrollY.offset() - 20);
      if (e.clientX > rect.right - 12) scrollX.scrollTo(scrollX.offset() + 30);
      if (e.clientX < rect.left + gutter * zoom) scrollX.scrollTo(scrollX.offset() - 30);
      const p = point(e);
      if (drag.kind === "reference") events.moveReference(p);
      else if (drag.kind === "cells") {
        if (drag.start.row !== p.row || drag.start.column !== p.column) drag.moved = true;
        events.select(drag.start, p, undefined, drag.keep);
      } else if (drag.kind === "row") events.axis("row", drag.start.row, p.row, drag.keep);
      else if (drag.kind === "column") events.axis("column", drag.start.column, p.column, drag.keep);
      else {
        drag.to = p;
        draw();
      }
    },
    { signal },
  );
  el.addEventListener(
    "pointerup",
    (e) => {
      if (drag?.secondClick && !drag.moved) {
        drag = null;
        events.edit();
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
        return;
      }
      if (drag?.kind === "cells" && !drag.moved && !e.shiftKey && !e.ctrlKey && !e.metaKey)
        lastCell = { address: address(drag.start.row, drag.start.column), time: e.timeStamp };
      if (drag?.kind === "fill") { if (drag.to) events.fillTo(drag.to); draw(); }
      if (drag?.kind === "reference") events.endReference();
      else if (drag && drag.kind !== "fill") {
        events.showTools();
        draw();
      }
      drag = null;
      valuePreview.hide();
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    },
    { signal },
  );
  function cancelDrag() {
    if (drag?.kind === "reference") events.endReference();
    drag = null;
    valuePreview.hide();
    draw();
  }
  el.addEventListener("pointercancel", cancelDrag, {signal});
  el.addEventListener("lostpointercapture", cancelDrag, {signal});
  el.addEventListener("keydown", e => {
    if (e.key === "Escape" && drag?.kind === "fill") {
      e.preventDefault();
      cancelDrag();
    }
  }, {signal});
  function finish(save) {
    if (!editing) return;
    const pos = editing;
    editing = null;
    edit.hidden = true;
    if (save) events.commit(pos, edit.value);
    else events.cancelEdit();
  }
  edit.addEventListener("blur", () => finish(true), { signal });
  edit.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing) return;
      if (!["Escape", "Enter", "Tab"].includes(e.key)) return;
      e.stopPropagation();
      e.preventDefault();
      finish(e.key !== "Escape");
      el.focus({ preventScroll: true });
      if (e.key === "Tab" && events.completionKey?.(e)) return;
      if (e.key !== "Escape")
        events.move(e.key === "Enter" ? (e.shiftKey ? -1 : 1) : 0, e.key === "Tab" ? (e.shiftKey ? -1 : 1) : 0);
    },
    { signal },
  );
  function reveal(p, panel) {
    const row = view.geo.rank(p.row);
    if (row == null) return;
    const x = w.offset(p.column),
      y = h.offset(row);
    const { horizontal, vertical } = panes();
    const scrollLeft = scrollX.offset(), scrollTop = scrollY.offset();
    if (p.column >= horizontal.freeze && x < scrollLeft + horizontal.seam)
      scrollX.scrollTo(x - horizontal.seam);
    else if (p.column >= horizontal.freeze && w.offset(p.column + 1) > scrollLeft + el.clientWidth - gutter)
      scrollX.scrollTo(w.offset(p.column + 1) - el.clientWidth + gutter);
    if (row >= vertical.freeze && y < scrollTop + vertical.seam) scrollY.scrollTo(y - vertical.seam);
    else if (row >= vertical.freeze && h.offset(row + 1) > scrollTop + el.clientHeight - heading)
      scrollY.scrollTo(h.offset(row + 1) - el.clientHeight + heading);
    if (!panel) return;
    const bounds = el.getBoundingClientRect();
    const { left, top, right, bottom } = cellClientRect(p.column, row, bounds, horizontal, vertical);
    if (left >= panel.right || right <= panel.left || top >= panel.bottom || bottom <= panel.top) return;
    if (p.column >= horizontal.freeze && panel.left - bounds.left - (gutter + horizontal.seam) * zoom >= right - left + 6)
      scrollX.scrollTo(scrollX.offset() + (right - panel.left + 6) / zoom);
    else if (row >= vertical.freeze && panel.bottom + 6 + bottom - top <= bounds.bottom)
      scrollY.scrollTo(scrollY.offset() - (panel.bottom - top + 6) / zoom);
  }
  return {
    finish,
    reveal,
    setZoom,
    getZoom: () => zoom,
    scrollByScreenY: pixels => scrollY.scrollTo(scrollY.offset() + pixels / zoom),
    resetClick() {
      lastCell = null;
    },
    highlight(refs) {
      if (refs.length === references.length && refs.every((ref,i) => ref.text === references[i].text && ref.sheet === references[i].sheet)) return;
      references = refs;
      draw();
    },
    update(next, scrollTo) {
      if (view && (view.sheet !== next.sheet || view.geo !== next.geo)) cancelResize?.();
      if (drag?.kind === "fill" && (view?.sheet !== next.sheet || view?.geo !== next.geo ||
          view?.a !== next.a || view?.b !== next.b)) {
        drag = null;
        valuePreview.hide();
      }
      const sheetChanged = next.sheet.id !== view?.sheet.id;
      const relayout =
        sheetChanged ||
        view?.geo !== next.geo ||
        next.a.row >= rowCount ||
        next.b.row >= rowCount ||
        next.a.column >= colCount ||
        next.b.column >= colCount;
      view = next;
      if (sheetChanged) {
        rowCount = 100;
        colCount = 26;
        scrollX.scrollTo(0);
        scrollY.scrollTo(0);
      }
      if (relayout) layout();
      if (scrollTo) reveal(scrollTo);
      draw();
    },
    edit(pos, text, selectEnd) {
      if (readOnly) return;
      reveal(pos);
      const i = view.geo.rank(pos.row);
      if (i == null) return;
      editing = pos;
      edit.hidden = false;
      edit.value = text;
      edit.style.textAlign = view.sheet.cells[address(pos.row, pos.column)]?.style?.align || "";
      const { horizontal, vertical } = panes();
      place(
        edit,
        gutter + horizontal.span(pos.column, pos.column).from,
        heading + vertical.span(i, i).from,
        Math.max(100, w.size(pos.column)),
        h.size(i),
      );
      edit.focus({ preventScroll: true });
      if (selectEnd) edit.setSelectionRange(text.length, text.length);
    },
    dispose() {
      cancelResize?.();
      stop.abort();
      size.disconnect();
      cancelAnimationFrame(frame);
      stage.remove();
      valuePreview.remove();
    },
  };
}
