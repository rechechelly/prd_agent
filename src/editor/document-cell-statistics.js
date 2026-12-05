import { Extension } from "@tiptap/core";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { CellSelection, isInTable, selectedRect } from "@tiptap/pm/tables";
import { cellStatistics, formatCellStatistics } from "./cell-statistics";
import { documentCellValue } from "./document-cell-formulas";

function selectedCellStatistics(state) {
  const { selection } = state;
  if (!(selection instanceof CellSelection || (selection instanceof TextSelection && selection.empty)) ||
      !isInTable(state)) return "";
  const { table, map, top, bottom, left, right } = selectedRect(state);
  return formatCellStatistics(cellStatistics(add => {
    for (let row = top; row < bottom; row++) {
      for (let col = left; col < right; col++) {
        const index = row * map.width + col, offset = map.map[index];
        if ((col && map.map[index - 1] === offset) || (row && map.map[index - map.width] === offset)) continue;
        const cell = table.nodeAt(offset);
        add(documentCellValue(table, cell, row, col), !!cell.attrs.formula);
      }
    }
  }));
}

export const DocumentCellStatistics = Extension.create({
  name: "documentCellStatistics",
  addProseMirrorPlugins() {
    return [new Plugin({
      view(view) {
        const output = document.getElementById("documentCellStats");
        function update({ state }, previous) {
          if (state.doc === previous?.doc && state.selection.eq(previous.selection)) return;
          output.textContent = selectedCellStatistics(state);
          output.hidden = !output.textContent;
        }
        update(view);
        return { update };
      },
    })];
  },
});
