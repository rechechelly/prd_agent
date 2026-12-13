import { ui } from "../i18n.js";
import { closeHistory } from "@tiptap/pm/history";
import { CellSelection, selectedRect } from "@tiptap/pm/tables";

const minColumnWidth = 25; // Matches the table extension's column-resize minimum.

export function isWholeTable(selection, rect) {
  return selection instanceof CellSelection && rect.left === 0 && rect.top === 0 &&
    rect.right === rect.map.width && rect.bottom === rect.map.height;
}

export function setColumnWidths(tr, start, map, widths) {
  const seen = new Set();
  map.map.forEach((offset, index) => {
    if (seen.has(offset)) return;
    seen.add(offset);
    const pos = start + offset, cell = tr.doc.nodeAt(pos), left = index % map.width;
    const colwidth = widths.slice(left, left + cell.attrs.colspan);
    if (String(colwidth) !== String(cell.attrs.colwidth)) tr.setNodeAttribute(pos, "colwidth", colwidth);
  });
}

export function installTableWidthHandle(editor) {
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "tableWidthHandle";
  handle.title = handle.ariaLabel = ui("拖动调整整表宽度");
  handle.textContent = "↔";
  handle.hidden = true;
  editor.view.dom.after(handle);
  let drag;

  function target() {
    if (!(editor.state.selection instanceof CellSelection)) return;
    const rect = selectedRect(editor.state);
    if (!isWholeTable(editor.state.selection, rect)) return;
    const table = editor.view.nodeDOM(rect.tableStart + rect.map.map[0]).closest("table");
    const cols = [...table.querySelectorAll(":scope > colgroup > col")];
    if (cols.length !== rect.map.width) return;
    const widths = cols.map(col => col.getBoundingClientRect().width);
    if (widths.some(w => w <= 0)) return;
    return { rect, table, cols, widths, total: widths.reduce((a, b) => a + b, 0) };
  }
  function scaled({ widths, total }, delta) {
    const smallest = widths.reduce((a, b) => Math.min(a, b));
    const ratio = Math.max((total + delta) / total, Math.min(1, minColumnWidth / smallest));
    return widths.map(w => Math.round(w * ratio));
  }
  function currentTable({ tableStart, table }) {
    const doc = editor.state.doc;
    return tableStart <= doc.content.size && doc.nodeAt(tableStart - 1) === table;
  }
  function commit({ rect }, widths) {
    if (!currentTable(rect)) return;
    const tr = closeHistory(editor.state.tr);
    setColumnWidths(tr, rect.tableStart, rect.map, widths);
    if (tr.docChanged) editor.view.dispatch(tr);
  }
  function restore() {
    if (!drag) return;
    const { table, cols, rect, original } = drag;
    drag = null;
    if (currentTable(rect)) {
      table.style.width = original.width;
      table.style.minWidth = original.minWidth;
      cols.forEach((col, i) => col.style.width = original.columns[i]);
    }
  }
  handle.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary) return;
    const current = target();
    if (!current) return;
    e.preventDefault();
    const { table, cols } = current;
    drag = { ...current, x:e.clientX, original:{width:table.style.width, minWidth:table.style.minWidth,
      columns:cols.map(col => col.style.width)} };
    handle.setPointerCapture(e.pointerId);
  };
  handle.onpointermove = e => {
    if (!drag || !handle.hasPointerCapture(e.pointerId)) return;
    if (!currentTable(drag.rect)) return restore();
    const widths = scaled(drag, e.clientX - drag.x);
    drag.cols.forEach((col, i) => col.style.width = widths[i] + "px");
    drag.table.style.minWidth = "";
    drag.table.style.width = widths.reduce((a, b) => a + b, 0) + "px";
    position(drag.table);
  };
  handle.onpointerup = e => {
    if (!drag || !handle.hasPointerCapture(e.pointerId)) return;
    const current = drag, delta = e.clientX - drag.x;
    restore();
    if (delta) commit(current, scaled(current, delta));
    position(current.table);
  };
  handle.onlostpointercapture = () => {
    const table = drag?.table;
    restore();
    if (table) position(table);
  };
  handle.onkeydown = e => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const current = target();
    if (current) commit(current, scaled(current, e.key === "ArrowLeft" ? -16 : 16));
  };
  function position(table) {
    handle.hidden = !table;
    if (!table) return;
    const box = table.getBoundingClientRect(), clip = table.parentElement.getBoundingClientRect();
    const pane = table.closest("#paperScroll").getBoundingClientRect();
    const top = Math.max(box.top, pane.top), bottom = Math.min(box.bottom, pane.bottom);
    const right = Math.min(box.right, clip.right, pane.right);
    if (bottom <= top || right <= Math.max(box.left, clip.left, pane.left)) {
      handle.hidden = true;
      return;
    }
    handle.style.left = (right - handle.offsetWidth / 2) + "px";
    handle.style.top = ((top + bottom - handle.offsetHeight) / 2) + "px";
  }
  return { handle, position };
}
