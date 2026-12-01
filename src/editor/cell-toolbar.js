import { Extension } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, isInTable, selectedRect } from "@tiptap/pm/tables";
import { cellAddress } from "../../shared/table-cells.mjs";
import { floatingToolbar, placeToolbar, watchToolbar } from "./text-toolbar";

export const CellAlignment = Extension.create({
  name: "cellAlignment",
  addGlobalAttributes() {
    return [{ types: ["tableCell", "tableHeader"], attributes: {
      cellAlign: {
        default: null,
        parseHTML: el => {
          const value = el.style.textAlign || el.getAttribute("align");
          return ["left", "center", "right"].includes(value) ? value : null;
        },
        renderHTML: attrs => attrs.cellAlign ? { style: "text-align:" + attrs.cellAlign } : {},
      },
    } }];
  },
});

export function installCellToolbar(editor, button, quote) {
  const bar = floatingToolbar("单元格工具");
  const root = editor.view.dom;
  const merge = button("合并单元格", "合并", () => editor.chain().focus().mergeCells().run());
  const split = button("取消合并单元格", "拆分", () => editor.chain().focus().splitCell().run());
  bar.append(merge, split);
  const aligns = ["left", "center", "right"].map((align, i) => {
    const label = ["左对齐", "居中", "右对齐"][i];
    const control = button(label, label, () => {
      const { map, tableStart, ...rect } = selectedRect(editor.state);
      const tr = editor.state.tr;
      for (const offset of map.cellsInRect(rect)) {
        const pos = tableStart + offset, node = tr.doc.nodeAt(pos);
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, cellAlign: align });
      }
      editor.view.dispatch(tr);
      editor.view.focus();
    });
    bar.append(control);
    return control;
  });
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
    bar.hidden = true;
    if ((!editor.view.hasFocus() && !bar.contains(document.activeElement)) || !root.getClientRects().length ||
        !(selection instanceof CellSelection || (selection instanceof TextSelection && selection.empty)) ||
        !isInTable(editor.state)) return;
    const rect = selectedRect(editor.state);
    const offsets = rect.map.cellsInRect(rect);
    const bounds = root.closest("#paperScroll").getBoundingClientRect();
    const first = selection instanceof CellSelection ? selection.$headCell.pos : rect.tableStart + offsets[0];
    const anchor = editor.view.nodeDOM(first).getBoundingClientRect();
    merge.disabled = !editor.can().mergeCells();
    split.disabled = !editor.can().splitCell();
    aligns.forEach((control,i) => control.setAttribute("aria-pressed", offsets.every(pos =>
      (rect.table.nodeAt(pos).attrs.cellAlign || "left") === ["left","center","right"][i])));
    placeToolbar(bar, anchor, bounds);
  }
  editor.on("transaction", watchToolbar(refresh));
}
