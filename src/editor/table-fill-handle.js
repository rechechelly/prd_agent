import { ui } from "../i18n.js";
import { fillExtent } from "../../shared/table-fill.mjs";
import { documentFillEnd, fillDocumentCells, fillSource, previewDocumentFill } from "./table-fill";
import { createFillPreview } from "./fill-preview";

export function installTableFillHandle(editor) {
  const handle = document.createElement("button"), preview = document.createElement("div");
  handle.type = "button";
  handle.tabIndex = -1;
  handle.className = "tableFillHandle docFillHandle";
  handle.title = handle.ariaLabel = ui("拖动填充，或双击按左列向下填充");
  handle.textContent = "+";
  preview.className = "tableFillRange docFillPreview";
  preview.ariaHidden = "true";
  handle.hidden = preview.hidden = true;
  editor.view.dom.after(handle, preview);
  const valuePreview = createFillPreview();
  let shown, drag;
  const pane = editor.view.dom.closest("#paperScroll");
  const cellDOM = (rect, r, c) => editor.view.nodeDOM(rect.tableStart + rect.map.map[r * rect.map.width + c]);

  function position(rect, corner, clip, bounds) {
    shown = rect && {rect, doc: editor.state.doc, selection: editor.state.selection};
    handle.hidden = !rect || corner.right < Math.max(clip.left, bounds.left) || corner.right > Math.min(clip.right, bounds.right) + 1 ||
      corner.bottom <= bounds.top || corner.bottom > bounds.bottom;
    if (!handle.hidden) {
      handle.style.left = corner.right + "px";
      handle.style.top = corner.bottom + "px";
    }
    if (drag && (!shown || !current(drag))) cancel();
  }
  function current(snapshot) {
    return snapshot && snapshot.doc === editor.state.doc && snapshot.selection.eq(editor.state.selection) && editor.isEditable;
  }
  function cancel() {
    const id = drag?.id;
    drag = null;
    preview.hidden = true;
    valuePreview.hide();
    if (id !== undefined && handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
  }
  function move(e) {
    if (!drag || drag.id !== e.pointerId) return;
    if (!current(drag)) return cancel();
    const source = drag.rect;
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4 && !drag.moved) return;
    drag.moved = true;
    const bounds = pane.getBoundingClientRect();
    if (e.type === "pointermove" && e.clientX >= bounds.left && e.clientX <= bounds.right) {
      if (e.clientY >= bounds.bottom - 12 && e.clientY <= bounds.bottom) pane.scrollTop += 20;
      if (e.clientY >= bounds.top && e.clientY <= bounds.top + 12) pane.scrollTop -= 20;
    }
    const td = document.elementsFromPoint(e.clientX, e.clientY).find(el => el.matches("td,th"));
    drag.point = null;
    preview.hidden = true;
    valuePreview.hide();
    if (!td || td.closest("table") !== drag.table) return;
    const offset = editor.view.posAtDOM(td, 0) - 1 - source.tableStart;
    const {top:row, left:column} = source.map.findCell(offset);
    const seed = fillSource(source);
    if (row >= seed.top && row <= seed.bottom && column >= seed.left && column <= seed.right) return;
    drag.point = {row, column};
    const key = row + ":" + column;
    if (drag.previewKey !== key) {
      drag.previewKey = key;
      drag.result = previewDocumentFill(editor.state, drag.point);
    }
    if (!drag.result) { drag.point = null; return; }
    const {area} = fillExtent(seed, drag.point);
    const a = cellDOM(source, area.top, area.left).getBoundingClientRect();
    const b = cellDOM(source, area.bottom, area.right).getBoundingClientRect();
    const clip = drag.table.parentElement.getBoundingClientRect();
    const left = Math.max(a.left, clip.left, bounds.left), top = Math.max(a.top, bounds.top);
    preview.hidden = false;
    Object.assign(preview.style, {left:left+"px", top:top+"px",
      width:Math.max(0, Math.min(b.right, clip.right, bounds.right) - left)+"px",
      height:Math.max(0, Math.min(b.bottom, bounds.bottom) - top)+"px"});
    const end = cellDOM(source, drag.result.row, drag.result.column).getBoundingClientRect();
    valuePreview.show(drag.result.value, end, bounds);
  }
  handle.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary || !current(shown)) return;
    const source = shown.rect;
    e.preventDefault();
    drag = {...shown, id:e.pointerId, x:e.clientX, y:e.clientY,
      table:cellDOM(source, source.top, source.left).closest("table")};
    handle.setPointerCapture(e.pointerId);
  };
  handle.onpointermove = move;
  handle.onpointerup = e => {
    if (drag?.id !== e.pointerId) return;
    move(e);
    const point = drag?.point;
    cancel();
    if (point) fillDocumentCells(editor, point);
  };
  handle.onlostpointercapture = handle.onpointercancel = cancel;
  handle.ondblclick = e => {
    e.preventDefault();
    if (!current(shown)) return;
    const point = documentFillEnd(shown.rect);
    if (point) fillDocumentCells(editor, point);
  };
  function escape(e) {
    if (drag && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  }
  document.addEventListener("keydown", escape, true);
  editor.on("destroy", () => {
    document.removeEventListener("keydown", escape, true);
    cancel();
    handle.remove();
    preview.remove();
    valuePreview.remove();
  });
  return position;
}
