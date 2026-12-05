import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, isInTable, selectedRect } from "@tiptap/pm/tables";
import { cellAddress } from "../../shared/table-cells.mjs";
import { icon } from "../shared";
import { installAlignmentMenu } from "./cell-alignment";
import { fillableRange, fillDocumentCells } from "./table-fill";
import { installTableFillHandle } from "./table-fill-handle";
import { downloadCellRange } from "./table-csv";
import { cellMarkRanges } from "./selection-marks";
import { floatingToolbar, placeTableToolbar } from "./floating-toolbar";
import { installTableWidthHandle, isWholeTable } from "./table-width";
import { installMarkControls, watchToolbar } from "./text-toolbar";

export function installCellToolbar(editor, button, quote, getFile) {
  const bar = floatingToolbar("单元格工具");
  bar.classList.add("cellToolbar");
  const root = editor.view.dom;
  const width = installTableWidthHandle(editor);
  const positionFill = installTableFillHandle(editor);
  document.getElementById("editorFooter").before(bar);
  const merge = button("合并单元格", "合并", () => editor.chain().focus().mergeCells().run());
  const split = button("取消合并单元格", "拆分", () => editor.chain().focus().splitCell().run());
  const fillDown = button("向下填充（以选区首行为准）", "向下填充", () => fillDocumentCells(editor, {direction:"down"}));
  const fillRight = button("向右填充（以选区首列为准）", "向右填充", () => fillDocumentCells(editor, {direction:"right"}));
  bar.append(merge, split, fillDown, fillRight);
  const refreshAlign = installAlignmentMenu(bar, editor, button);
  const refreshMarks = installMarkControls(bar, editor, button, () => cellMarkRanges(editor.state));
  const csv = button("下载所选单元格为 CSV", "", () => {
    const rect = selectedRect(editor.state);
    downloadCellRange(rect, getFile()?.title, (row, col) => {
      const { map, table } = rect, i = row * map.width + col, offset = map.map[i];
      if ((col > 0 && map.map[i - 1] === offset) || (row > 0 && map.map[i - map.width] === offset)) return "";
      const cell = table.nodeAt(offset);
      return cell.textBetween(0, cell.content.size, "\n", node => node.type.name === "hardBreak" ? "\n" : node.attrs.alt || "");
    });
  });
  csv.className = "cellExport";
  csv.innerHTML = icon("download");
  bar.append(csv);
  bar.append(button("针对选中单元格提问", "问 Agent", () => {
    const rect = selectedRect(editor.state), cells = [];
    let table;
    for (const offset of rect.map.cellsInRect(rect)) {
      const dom = editor.view.nodeDOM(rect.tableStart + offset);
      table = dom.closest("table");
      const { top, left } = rect.map.findCell(offset);
      const header = rect.table.nodeAt(rect.map.map[left]).textContent.slice(0, 160);
      const sample = rect.table.nodeAt(offset).textContent.replace(/\s/g, "").slice(0, 160);
      cells.push({ sample, row: dom.parentElement.rowIndex, column: dom.cellIndex, address: cellAddress(top + 1, left + 1), header });
    }
    const tableIndex = Array.from(root.querySelectorAll("table")).indexOf(table);
    void quote(null, { tableIndex, cells, text: "表格选区 " + cells[0].address +
      (cells.length > 1 ? " 至 " + cells.at(-1).address + "（" + cells.length + " 格）" : "") });
  }));
  function refresh() {
    const { selection } = editor.state;
    if ((!editor.view.hasFocus() && !bar.contains(document.activeElement) && document.activeElement !== width.handle) || !root.getClientRects().length ||
        !(selection instanceof CellSelection || (selection instanceof TextSelection && selection.empty)) ||
        !isInTable(editor.state)) {
      bar.hidden = true;
      width.position(null);
      positionFill(null);
      refreshAlign();
      refreshMarks();
      return;
    }
    const rect = selectedRect(editor.state);
    const offsets = rect.map.cellsInRect(rect);
    const cellAt = (row, col) => editor.view.nodeDOM(rect.tableStart + rect.map.map[row * rect.map.width + col]);
    const first = cellAt(rect.top, rect.left);
    const corner = cellAt(rect.bottom - 1, rect.right - 1);
    const a = first.getBoundingClientRect(), b = corner.getBoundingClientRect();
    const bounds = root.closest("#paperScroll").getBoundingClientRect();
    const clip = first.closest(".tableWrapper").getBoundingClientRect();
    const left = Math.max(a.left, clip.left), right = Math.min(b.right, clip.right);
    // Leave the column selection rail above the table free for the next drag or Shift-click.
    const top = rect.top === 0 ? a.top - 26 : a.top;
    const regular = fillableRange(rect, offsets);
    const canFill = selection instanceof CellSelection && regular;
    positionFill(editor.isEditable && regular && !isWholeTable(selection, rect) ? rect : null, b, clip, bounds);
    width.position(isWholeTable(selection, rect) ? first.closest("table") : null);
    fillDown.hidden = !canFill || rect.bottom - rect.top < 2;
    fillRight.hidden = !canFill || rect.right - rect.left < 2;
    merge.disabled = !editor.can().mergeCells();
    split.disabled = !editor.can().splitCell();
    if (left >= right || b.bottom <= bounds.top || a.top >= bounds.bottom) bar.hidden = true;
    else placeTableToolbar(bar, {top, bottom:b.bottom, left, right}, bounds);
    refreshAlign(rect, offsets);
    refreshMarks();
  }
  editor.on("transaction", watchToolbar(refresh));
  return bar;
}
