import { ui } from "../i18n.js";
import { buildTableGrid } from "../../shared/table-grid.mjs";
import { floatingToolbar, placeTableToolbar } from "../editor/floating-toolbar";
import { downloadCellRange } from "../editor/table-csv";
import { icon } from "../icons";

function boundsOf(cell) {
  return { top: cell.row, bottom: cell.row + cell.rowspan, left: cell.column, right: cell.column + cell.colspan };
}

function include(rect, other) {
  rect.top = Math.min(rect.top, other.top);
  rect.bottom = Math.max(rect.bottom, other.bottom);
  rect.left = Math.min(rect.left, other.left);
  rect.right = Math.max(rect.right, other.right);
}

// A rectangle that cuts a merged cell expands to include that cell in full.
function selectedCells(grid, rect) {
  const nodes = new Set();
  let count;
  do {
    count = nodes.size;
    for (let r = rect.top; r < rect.bottom; r++)
      for (let c = rect.left; c < rect.right; c++) {
        const node = grid.matrix[r][c];
        if (!node || nodes.has(node)) continue;
        nodes.add(node);
        include(rect, boundsOf(grid.byNode.get(node)));
      }
  } while (count !== nodes.size);
  return nodes;
}

function cellText(cell) {
  if (!cell.querySelector("img")) return cell.innerText;
  // Keep image descriptions in the CSV without modifying the displayed table.
  const copy = cell.cloneNode(true);
  for (const image of copy.querySelectorAll("img")) image.replaceWith(image.alt);
  for (const br of copy.querySelectorAll("br")) br.replaceWith("\n");
  for (const block of copy.querySelectorAll("p + p, div + div")) block.prepend("\n");
  return copy.textContent;
}

export function bindSharedDocument(frame, title, openImage, notice, openPrototype) {
  const doc = frame.contentDocument, win = doc.defaultView;
  const listeners = new AbortController(), opts = { signal: listeners.signal };
  const style = doc.createElement("style");
  style.textContent = 'img[src^="data:image/" i]{cursor:zoom-in}[data-xuye-selected]{outline:2px solid #7795eb!important;outline-offset:-2px;box-shadow:inset 0 0 0 9999px #5279ed21}';
  doc.head.append(style);
  const bar = floatingToolbar(ui("单元格工具"));
  bar.classList.add("sharedCellTools");
  frame.after(bar);
  let table, grid, anchor, rect, drag, selection = new Set();
  function clear() {
    for (const cell of selection) cell.removeAttribute("data-xuye-selected");
    selection.clear();
    table = grid = rect = anchor = drag = null;
    bar.hidden = true;
  }
  function layout() {
    if (!rect) return;
    const f = frame.getBoundingClientRect(), t = table.getBoundingClientRect();
    let top = Infinity, left = Infinity, bottom = -Infinity, right = -Infinity;
    for (const cell of selection) {
      const r = cell.getBoundingClientRect();
      top = Math.min(top, f.top + r.top); left = Math.min(left, f.left + r.left);
      bottom = Math.max(bottom, f.top + r.bottom); right = Math.max(right, f.left + r.right);
    }
    const bounds = {top:Math.max(0,f.top), bottom:Math.min(innerHeight,f.bottom), left:Math.max(0,f.left), right:Math.min(innerWidth,f.right)};
    bounds.width = bounds.right - bounds.left;
    if (t.width && left < bounds.right && right > bounds.left)
      placeTableToolbar(bar, {top,bottom,left,right}, bounds);
    else bar.hidden = true;
  }
  function select(range) {
    const next = selectedCells(grid, range);
    for (const cell of selection) if (!next.has(cell)) cell.removeAttribute("data-xuye-selected");
    for (const cell of next) if (!selection.has(cell)) cell.setAttribute("data-xuye-selected", "");
    rect = range;
    selection = next;
    layout();
  }
  function selectTo(cell, extend) {
    const target = cell.closest("table");
    if (target !== table) {
      clear();
      grid = buildTableGrid(Array.from(target.rows), row => row.cells, (node, remaining) => ({
        rowspan: Math.min(node.rowSpan || remaining, remaining), colspan: node.colSpan,
      }));
      table = target;
    }
    if (!extend || !anchor) anchor = cell;
    const range = boundsOf(grid.byNode.get(anchor));
    include(range, boundsOf(grid.byNode.get(cell)));
    select(range);
  }
  function button(label, html, action) {
    const b = document.createElement("button");
    b.type = "button"; b.title = b.ariaLabel = label; b.innerHTML = html;
    b.onclick = action;
    bar.append(b);
  }
  button(ui("选中全部单元格"), icon("table"), () => select({top:0, bottom:grid.height, left:0, right:grid.width}));
  button(ui("选中整行"), ui("整行"), () => select({...rect, left:0, right:grid.width}));
  button(ui("选中整列"), ui("整列"), () => select({...rect, top:0, bottom:grid.height}));
  button(ui("下载所选单元格为 CSV"), icon("download"), () =>
    downloadCellRange(rect, title, (row, col) => {
      const cell = grid.byNode.get(grid.matrix[row][col]);
      return cell?.row === row && cell.column === col ? cellText(cell.node) : "";
    }));

  doc.addEventListener("pointerdown", e => {
    if (e.button || !e.isPrimary) return;
    const cell = e.target.closest("td,th");
    if (!cell || e.target.closest("a,img,button,input,select,textarea")) return clear();
    if (e.shiftKey) e.preventDefault();
    try { selectTo(cell, e.shiftKey); }
    catch (error) { clear(); notice(error.message); return; }
    drag = {id:e.pointerId, start:cell, last:cell};
  }, opts);
  doc.addEventListener("pointermove", e => {
    if (drag?.id !== e.pointerId || !(e.buttons & 1)) return;
    const cell = doc.elementFromPoint(e.clientX,e.clientY)?.closest("td,th");
    if (!cell || cell === drag.last || cell.closest("table") !== table) return;
    drag.last = cell;
    win.getSelection()?.removeAllRanges();
    selectTo(cell, true);
  }, opts);
  doc.addEventListener("dragstart", e => { if (drag) e.preventDefault(); }, opts);
  doc.addEventListener("selectstart", e => { if (drag && drag.last !== drag.start) e.preventDefault(); }, opts);
  doc.addEventListener("pointerup", () => {
    if (drag && drag.last !== drag.start) win.getSelection()?.removeAllRanges();
    drag = null;
  }, opts);
  doc.addEventListener("pointercancel", () => { drag = null; }, opts);
  doc.addEventListener("click", e => {
    const href = e.target.closest("a[href]")?.getAttribute("href");
    if (openPrototype && !e.defaultPrevented && /^(?:\.\/)?prototype\.html(?:[?#].*)?$/i.test(href)) {
      e.preventDefault();
      openPrototype();
      return;
    }
    const image = e.target.closest("img");
    if (!image?.naturalWidth || !/^data:image\//i.test(image.currentSrc) || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    openImage(image);
  }, opts);
  const escape = e => { if (e.key === "Escape") clear(); };
  doc.addEventListener("keydown", escape, opts);
  bar.addEventListener("keydown", escape, opts);
  document.addEventListener("pointerdown", e => { if (!bar.contains(e.target)) clear(); }, opts);
  doc.addEventListener("scroll", layout, {...opts,capture:true});
  window.addEventListener("scroll", layout, opts);
  window.addEventListener("resize", layout, opts);
  return () => { listeners.abort(); clear(); bar.remove(); style.remove(); };
}
