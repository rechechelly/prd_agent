import { address, columnName, limit, ROWS, COLS, sizedAxis, selectionBounds } from "./geometry";
import { fillExtent } from "./fill";
import { paintCell } from "./clipboard";

const gutter = 48,
  heading = 29;
export function createGrid(el, events, readOnly) {
  const stage = document.createElement("div"),
    layer = document.createElement("div"),
    edit = document.createElement("input");
  stage.className = "ss-stage";
  layer.className = "ss-layer";
  edit.className = "ss-editor";
  edit.hidden = true;
  edit.setAttribute("aria-label", "编辑单元格");
  edit.spellcheck = false;
  el.tabIndex = 0;
  el.setAttribute("role", "grid");
  el.setAttribute("aria-multiselectable", "true");
  el.setAttribute("aria-description", "按住 Ctrl 或 Command 可追加不相邻的选区");
  el.setAttribute("aria-label", "工作表网格");
  el.setAttribute("aria-readonly", String(readOnly));
  stage.append(layer, edit);
  el.append(stage);
  let view,
    h,
    w,
    rowCount = 100,
    colCount = 26,
    frame,
    drag,
    lastCell,
    editing;
  const stop = new AbortController(),
    signal = stop.signal;
  function layout() {
    const { geo, a, b } = view;
    rowCount =
      geo.visible?.length ?? Math.min(ROWS, Math.max(100, rowCount, geo.lastRow + 15, a.row + 5, b.row + 5));
    colCount = Math.min(COLS, Math.max(colCount, geo.lastCol + 5, a.column + 3, b.column + 3));
    h = sizedAxis(rowCount, 29, geo.heights);
    w = sizedAxis(colCount, 116, geo.widths);
    stage.style.width = gutter + w.offset(colCount) + "px";
    stage.style.height = heading + h.offset(rowCount) + "px";
    el.setAttribute("aria-rowcount", String(geo.visible ? geo.lastRow + 1 : rowCount));
    el.setAttribute("aria-colcount", String(colCount));
  }
  function place(node, x, y, width, height) {
    Object.assign(node.style, { left: x + "px", top: y + "px", width: width + "px", height: height + "px" });
  }
  function render() {
    frame = 0;
    if (!view) return;
    const { sheet, geo, a, b, display } = view;
    const area = selectionBounds(a, b),
      nodes = document.createDocumentFragment();
    const x0 = el.scrollLeft,
      y0 = el.scrollTop;
    const r0 = h.index(y0),
      c0 = w.index(x0);
    const r1 = h.index(y0 + el.clientHeight),
      c1 = w.index(x0 + el.clientWidth);
    function box(cls, text, x, y, width, height) {
      const e = document.createElement("div");
      e.className = cls;
      e.textContent = text;
      place(e, x, y, width, height);
      nodes.append(e);
      return e;
    }
    const visibleMerges = geo.merges.filter(
      (m) => m.bottom >= geo.physical(r0) && m.top <= geo.physical(r1) && m.right >= c0 && m.left <= c1,
    );
    function cellAt(row, column, topRank, endRank, endColumn) {
      const key = address(row, column),
        style = sheet.cells[key]?.style;
      const cell = box(
        "ss-cell",
        display(key),
        gutter + w.offset(column),
        heading + h.offset(topRank),
        w.offset(endColumn + 1) - w.offset(column),
        h.offset(endRank + 1) - h.offset(topRank),
      );
      cell.dataset.cell = key;
      cell.id = view.uid + "-" + key;
      cell.setAttribute("role", "gridcell");
      cell.setAttribute("aria-rowindex", String(row + 1));
      cell.setAttribute("aria-colindex", String(column + 1));
      const selected = view.areas.some(
        (rect) => rect.top <= row && rect.bottom >= row && rect.left <= column && rect.right >= column,
      );
      cell.setAttribute("aria-selected", String(selected));
      const proposal = view.proposals?.get(key);
      const shownStyle = proposal ? proposal.style : style;
      paintCell(cell, shownStyle);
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
      if (!shownStyle?.align && typeof view.value(sheet.id, key) === "number") cell.style.textAlign = "right";
    }
    for (const m of visibleMerges) {
      const topRank = geo.rank(m.top);
      if (topRank != null) cellAt(m.top, m.left, topRank, geo.rank(m.bottom) ?? topRank, m.right);
    }
    for (let i = r0; i <= r1; i++) {
      const row = geo.physical(i),
        top = heading + h.offset(i);
      const merged = visibleMerges.filter((m) => m.top <= row && m.bottom >= row);
      for (let c = c0; c <= c1; c++)
        if (!merged.some((m) => m.left <= c && m.right >= c)) cellAt(row, c, i, i, c);
      const rowhead = box("ss-head ss-row", String(row + 1), x0, top, gutter, h.size(i));
      rowhead.setAttribute("role", "rowheader");
      rowhead.dataset.row = row;
    }
    for (let c = c0; c <= c1; c++) {
      const col = columnName(c),
        filtered = Object.hasOwn(view.filters, col);
      const node = box(
        "ss-head ss-col",
        col + (filtered ? " ▾" : ""),
        gutter + w.offset(c),
        y0,
        w.size(c),
        heading,
      );
      node.setAttribute("role", "columnheader");
      node.dataset.column = c;
      if (filtered) node.classList.add("ss-filtered");
    }
    const corner = box("ss-head ss-corner", "◢", x0, y0, gutter, heading);
    corner.title = "选择数据区域";
    corner.dataset.corner = "";
    if (drag?.kind === "fill" && drag.to) {
      const { area: preview } = fillExtent(area, drag.to),
        top = geo.rank(preview.top),
        bottom = geo.rank(preview.bottom);
      if (top != null && bottom != null)
        box(
          "ss-outline ss-fill-preview",
          "",
          gutter + w.offset(preview.left),
          heading + h.offset(top),
          w.offset(preview.right + 1) - w.offset(preview.left),
          h.offset(bottom + 1) - h.offset(top),
        );
    }
    for (const [i, rect] of view.areas.entries()) {
      const topRank = geo.rank(rect.top),
        bottomRank = geo.rank(rect.bottom);
      if (topRank == null || bottomRank == null) continue;
      const x = gutter + w.offset(rect.left),
        y = heading + h.offset(topRank);
      const width = w.offset(rect.right + 1) - w.offset(rect.left),
        height = h.offset(bottomRank + 1) - h.offset(topRank);
      const active = i === view.areas.length - 1;
      box(active ? "ss-outline" : "ss-outline ss-secondary", "", x, y, width, height);
      if (!readOnly && view.areas.length === 1) {
        const handle = box("ss-handle", "", x + width - 5, y + height - 5, 8, 8);
        handle.dataset.fill = "";
        handle.title = "拖动填充";
      }
    }
    el.setAttribute("aria-activedescendant", view.uid + "-" + address(a.row, a.column));
    layer.replaceChildren(nodes);
  }
  const draw = () => {
    if (!frame) frame = requestAnimationFrame(render);
  };
  function point(event) {
    const rect = el.getBoundingClientRect();
    const cx = limit(event.clientX - rect.left - gutter, 0, Math.max(0, el.clientWidth - gutter - 1));
    const cy = limit(event.clientY - rect.top - heading, 0, Math.max(0, el.clientHeight - heading - 1));
    return { row: view.geo.physical(h.index(cy + el.scrollTop)), column: w.index(cx + el.scrollLeft) };
  }
  el.addEventListener(
    "scroll",
    () => {
      if (!view) return;
      const growRows =
        !view.geo.visible && rowCount < ROWS && el.scrollTop + el.clientHeight >= stage.offsetHeight - 20;
      const growCols = colCount < COLS && el.scrollLeft + el.clientWidth >= stage.offsetWidth - 20;
      if (growRows) rowCount = Math.min(ROWS, rowCount + 100);
      if (growCols) colCount = Math.min(COLS, colCount + 16);
      if (growRows || growCols) layout();
      draw();
    },
    { signal },
  );
  const size = new ResizeObserver(draw);
  size.observe(el);
  el.addEventListener(
    "pointerdown",
    (e) => {
      if (!view || e.button !== 0 || e.target === edit) return;
      if (editing) finish(true);
      el.focus({ preventScroll: true });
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
      if (target.hasAttribute("data-corner")) {
        events.selectAll();
        return;
      }
      const add = e.ctrlKey || e.metaKey;
      const keep = add ? view.areas : e.shiftKey ? view.areas.slice(0, -1) : [];
      if (target.hasAttribute("data-fill")) {
        drag = { kind: "fill", start: p };
      } else if (target.hasAttribute("data-row")) {
        drag = { kind: "row", start: e.shiftKey && !add ? view.a : p, keep };
        events.axis("row", drag.start.row, p.row, keep);
      } else if (target.hasAttribute("data-column")) {
        drag = { kind: "column", start: e.shiftKey && !add ? view.a : p, keep };
        events.axis("column", drag.start.column, p.column, keep);
      } else {
        if (
          !readOnly &&
          !add &&
          !e.shiftKey &&
          lastCell?.address === address(p.row, p.column) &&
          e.timeStamp - lastCell.time < 380
        ) {
          lastCell = null;
          events.select(p, p);
          events.edit();
          return;
        }
        lastCell = { address: address(p.row, p.column), time: e.timeStamp };
        drag = { kind: "cells", start: e.shiftKey && !add ? view.a : p, keep };
        events.select(drag.start, p, undefined, keep);
      }
      el.setPointerCapture(e.pointerId);
    },
    { signal },
  );
  el.addEventListener(
    "pointermove",
    (e) => {
      if (!drag) return;
      const rect = el.getBoundingClientRect();
      if (e.clientY > rect.bottom - 12) el.scrollTop += 20;
      if (e.clientY < rect.top + heading) el.scrollTop -= 20;
      if (e.clientX > rect.right - 12) el.scrollLeft += 30;
      if (e.clientX < rect.left + gutter) el.scrollLeft -= 30;
      const p = point(e);
      if (drag.kind === "cells") events.select(drag.start, p, undefined, drag.keep);
      else if (drag.kind === "row") events.axis("row", drag.start.row, p.row, drag.keep);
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
      if (drag?.kind === "fill" && drag.to) events.fillTo(drag.to);
      drag = null;
      draw();
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    },
    { signal },
  );
  el.addEventListener(
    "pointercancel",
    () => {
      drag = null;
      draw();
    },
    { signal },
  );
  function finish(save) {
    if (!editing) return;
    const pos = editing;
    editing = null;
    edit.hidden = true;
    if (save) events.commit(pos, edit.value);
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
        events.move(
          e.key === "Enter" ? (e.shiftKey ? -1 : 1) : 0,
          e.key === "Tab" ? (e.shiftKey ? -1 : 1) : 0,
        );
    },
    { signal },
  );
  function reveal(p) {
    const row = view.geo.rank(p.row);
    if (row == null) return;
    const x = w.offset(p.column),
      y = h.offset(row);
    if (x < el.scrollLeft) el.scrollLeft = x;
    else if (w.offset(p.column + 1) > el.scrollLeft + el.clientWidth - gutter)
      el.scrollLeft = w.offset(p.column + 1) - el.clientWidth + gutter;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (h.offset(row + 1) > el.scrollTop + el.clientHeight - heading)
      el.scrollTop = h.offset(row + 1) - el.clientHeight + heading;
  }
  return {
    update(next, scrollTo) {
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
        el.scrollTo(0, 0);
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
      place(
        edit,
        gutter + w.offset(pos.column),
        heading + h.offset(i),
        Math.max(100, w.size(pos.column)),
        h.size(i),
      );
      edit.focus({ preventScroll: true });
      if (selectEnd) edit.setSelectionRange(text.length, text.length);
    },
    dispose() {
      stop.abort();
      size.disconnect();
      cancelAnimationFrame(frame);
      stage.remove();
    },
  };
}
