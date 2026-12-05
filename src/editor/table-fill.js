import { closeHistory } from "@tiptap/pm/history";
import { CellSelection, selectedRect } from "@tiptap/pm/tables";
import { translateFormula } from "../../shared/workbook-formulas.mjs";

export function fillableRange(rect, offsets) {
  return (
    offsets.length === (rect.right - rect.left) * (rect.bottom - rect.top) &&
    offsets.every((offset) => {
      const { rowspan, colspan } = rect.table.nodeAt(offset).attrs;
      return rowspan === 1 && colspan === 1;
    })
  );
}

export function fillDocumentCells(editor, down) {
  if (!(editor.state.selection instanceof CellSelection)) return false;
  const rect = selectedRect(editor.state);
  if (
    !fillableRange(rect, rect.map.cellsInRect(rect)) ||
    (down ? rect.bottom - rect.top : rect.right - rect.left) < 2
  )
    return false;

  const at = (row, col) => rect.map.map[row * rect.map.width + col];
  const tr = closeHistory(editor.state.tr);
  // Work backwards so an edit cannot shift the position of the next target.
  for (let row = rect.bottom - 1; row >= rect.top + Number(down); row--) {
    for (let col = rect.right - 1; col >= rect.left + Number(!down); col--) {
      const r = down ? rect.top : row,
        c = down ? col : rect.left;
      const source = rect.table.nodeAt(at(r, c)),
        target = rect.table.nodeAt(at(row, col));
      const pos = rect.tableStart + at(row, col);
      const formula = source.attrs.formula ? translateFormula(source.attrs.formula, row - r, col - c) : null;
      if (target.attrs.formula !== formula) tr.setNodeAttribute(pos, "formula", formula);
      if (target.attrs.cellType !== source.attrs.cellType)
        tr.setNodeAttribute(pos, "cellType", source.attrs.cellType);
      // The formula plugin updates computed results, even when they differ from the source.
      if ((!formula || target.attrs.formula !== formula) && !target.content.eq(source.content))
        tr.replaceWith(pos + 1, pos + target.nodeSize - 1, source.content);
    }
  }
  if (tr.docChanged) editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}
