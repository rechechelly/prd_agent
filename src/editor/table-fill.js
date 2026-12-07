import { closeHistory } from "@tiptap/pm/history";
import { Fragment } from "@tiptap/pm/model";
import { CellSelection, selectedRect } from "@tiptap/pm/tables";
import { documentCellInput } from "../../shared/document-cell-formulas.mjs";
import { adjacentFillEnd, fillEndpoint, fillExtent, fillPattern } from "../../shared/table-fill.mjs";
import { commitEditedCellFormula, editedCellFormulaTransaction, plainCellParagraph } from "./formula-cell-editor";

export function fillableRange(rect, offsets) {
  return offsets.length === (rect.right - rect.left) * (rect.bottom - rect.top) && offsets.every(offset => {
    const { rowspan, colspan } = rect.table.nodeAt(offset).attrs;
    return rowspan === 1 && colspan === 1;
  });
}

export const fillSource = rect => ({ top: rect.top, left: rect.left, bottom: rect.bottom - 1, right: rect.right - 1 });
const offsetAt = (rect, row, col) => rect.map.map[row * rect.map.width + col];
const cellAt = (rect, row, col) => rect.table.nodeAt(offsetAt(rect, row, col));
const rowsOf = area => Array.from({length: area.bottom - area.top + 1}, (_, i) => area.top + i);

export function documentFillEnd(rect) {
  return adjacentFillEnd(fillSource(rect), rect.map.height - 1, (r, c) => {
    const node = cellAt(rect, r, c);
    return node.attrs.formula || node.textBetween(0, node.content.size, "", "\uFFFC") !== "";
  });
}

function fillSeed(node) {
  const para = plainCellParagraph(node);
  return { node, formula: node.attrs.formula, value: para ? documentCellInput(para.textContent, node.attrs.cellType).value : undefined };
}

function fillTransaction(state, {direction, point}) {
  const rect = selectedRect(state), source = fillSource(rect);
  const bounds = point ? fillExtent(source, point) : {area: source, direction};
  const {area} = bounds;
  const targetRect = { ...rect, ...area, right: area.right + 1, bottom: area.bottom + 1 };
  if (!fillableRange(targetRect, rect.map.cellsInRect(targetRect))) return false;

  const pattern = fillPattern({
    source, rows: rowsOf(source), visibleRows: rowsOf(area), direction: bounds.direction, extend: !!point,
    cellAt: (r, c) => fillSeed(cellAt(rect, r, c)),
  });
  const tr = closeHistory(state.tr);
  // Reverse document order keeps the original offsets valid as cell contents change size.
  for (let row = area.bottom; row >= area.top; row--) {
    for (let col = area.right; col >= area.left; col--) {
      const fill = pattern(row, col);
      if (!fill) continue;
      const seed = fill.seed.node, target = cellAt(rect, row, col), formula = fill.formula ?? null;
      const pos = rect.tableStart + offsetAt(rect, row, col);
      if (target.attrs.formula !== formula) tr.setNodeAttribute(pos, "formula", formula);
      if (target.attrs.cellType !== seed.attrs.cellType) tr.setNodeAttribute(pos, "cellType", seed.attrs.cellType);
      let content = seed.content;
      if (fill.seriesValue !== undefined) {
        const para = seed.firstChild;
        const text = tr.doc.type.schema.text(String(fill.seriesValue), para.firstChild?.marks);
        content = Fragment.from(para.copy(Fragment.from(text)));
      }
      if ((!formula || target.attrs.formula !== formula) && !target.content.eq(content))
        tr.replaceWith(pos + 1, pos + target.nodeSize - 1, content);
    }
  }
  if (point) {
    const position = (r, c) => tr.mapping.map(rect.tableStart + offsetAt(rect, r, c));
    tr.setSelection(CellSelection.create(tr.doc, position(area.top, area.left), position(area.bottom, area.right)));
  }
  return tr;
}

export function previewDocumentFill(state, point) {
  const draft = editedCellFormulaTransaction(state);
  if (draft) state = state.applyTransaction(draft).state;
  const source = fillSource(selectedRect(state));
  const tr = fillTransaction(state, {point});
  if (!tr) return;
  const next = state.applyTransaction(tr).state;
  const end = fillEndpoint(source, point);
  const cell = cellAt(selectedRect(next), end.row, end.column);
  return { ...end, value: cell.textBetween(0, cell.content.size, "\n", "图片") };
}

export function fillDocumentCells(editor, options) {
  if (!options.point && !(editor.state.selection instanceof CellSelection)) return false;
  commitEditedCellFormula(editor.view);
  const tr = fillTransaction(editor.state, options);
  if (!tr) return false;
  if (tr.docChanged || tr.selectionSet) editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}
