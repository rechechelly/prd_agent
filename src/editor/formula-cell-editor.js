import { ui } from "../i18n.js";
import { closeHistory, isHistoryTransaction } from "@tiptap/pm/history";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { cellAround, CellSelection, goToNextCell } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { cellFromText } from "../../shared/workbook.mjs";

const editing = new PluginKey("formulaCellEditor");

export function plainCellParagraph(cell) {
  const paragraph = cell.firstChild;
  return cell.childCount === 1 && paragraph.type.name === "paragraph" && paragraph.children.every(child => child.isText)
    ? paragraph : null;
}

function editingCell(selection) {
  if (selection instanceof TextSelection) return cellAround(selection.$head);
  if (selection instanceof CellSelection && selection.$anchorCell.pos === selection.$headCell.pos) return selection.$headCell;
  return null;
}

function commitFormula(state, pos) {
  if (pos == null) return;
  const cell = state.doc.nodeAt(pos);
  if (!["cell", "header_cell"].includes(cell?.type.spec.tableRole) || cell.attrs.formula || cell.attrs.cellType === "text") return;
  const paragraph = plainCellParagraph(cell);
  if (!paragraph || paragraph.children.some(child => child.marks.some(mark => mark.type.spec.code))) return;
  const formula = paragraph.textContent.trim();
  if (formula.startsWith("=") && formula.length > 1 && formula.length <= 8192)
    return state.tr.setNodeAttribute(pos, "cellType", null).setNodeAttribute(pos, "formula", formula);
}

export function commitEditedCellFormula(view) {
  if (!view.editable || view.composing) return false;
  const tr = editedCellFormulaTransaction(view.state);
  if (!tr) return false;
  view.dispatch(tr);
  return true;
}

export function editedCellFormulaTransaction(state) {
  return commitFormula(state, editingCell(state.selection)?.pos);
}

function formulaInput(view, source) {
  const input = document.createElement("input");
  input.className = "docCellFormulaInput";
  input.setAttribute("aria-label", ui("编辑单元格公式"));
  input.spellcheck = false;
  input.maxLength = 8192;
  input.value = source;
  function finish(save, key, backward) {
    if (view.isDestroyed || !input.isConnected) return;
    const active = editing.getState(view.state);
    if (!active || active.formula !== source) return;
    const { pos } = active;
    const cell = view.state.doc.nodeAt(pos);
    const tr = closeHistory(view.state.tr).setMeta(editing, null);
    if (save && source !== input.value) {
      const { formula, value } = cellFromText(input.value);
      tr.setNodeAttribute(pos, "formula", formula ?? null);
      const type = typeof value === "string" ? "text" : typeof value;
      tr.setNodeAttribute(pos, "cellType", value == null ? null : type);
      if (!formula) {
        const text = value == null ? "" : String(value);
        const paragraph = cell.firstChild;
        tr.replaceWith(pos + 2, pos + 2 + paragraph.content.size,
          text ? tr.doc.type.schema.text(text, paragraph.firstChild?.marks) : []);
      }
    }
    if (key) tr.setSelection(TextSelection.create(tr.doc, pos + 2));
    view.dispatch(tr);
    if (key === "Tab") goToNextCell(backward ? -1 : 1)(view.state, view.dispatch);
    if (key) view.focus();
  }
  input.onkeydown = event => {
    if (event.isComposing || !["Enter", "Tab", "Escape"].includes(event.key)) return;
    event.preventDefault();
    finish(event.key !== "Escape", event.key, event.shiftKey);
  };
  input.onblur = () => finish(true);
  return input;
}

export const formulaCellEditor = new Plugin({
  key: editing,
  state: {
    init: () => null,
    apply(tr, active) {
      const next = tr.getMeta(editing);
      if (next !== undefined) return next;
      if (!active || !tr.docChanged) return active;
      const mapped = tr.mapping.mapResult(active.pos, 1);
      if (mapped.deleted || tr.doc.nodeAt(mapped.pos)?.attrs.formula !== active.formula) return null;
      return { ...active, pos: mapped.pos };
    },
  },
  appendTransaction(transactions, before, state) {
    if (before.selection.eq(state.selection) || transactions.some(isHistoryTransaction)) return;
    const previous = editingCell(before.selection);
    if (!previous) return;
    let pos = previous.pos;
    for (const tr of transactions) {
      const mapped = tr.mapping.mapResult(pos);
      if (mapped.deleted) return;
      pos = mapped.pos;
    }
    if (editingCell(state.selection)?.pos !== pos) return commitFormula(state, pos);
  },
  props: {
    handleDOMEvents: {
      blur(view) {
        commitEditedCellFormula(view);
        return false;
      },
      dblclick(view, event) {
        if (!view.editable || event.button !== 0 || event.target instanceof HTMLInputElement) return false;
        const dom = event.target.closest?.("td[data-formula],th[data-formula]");
        if (!dom) return false;
        const pos = view.posAtDOM(dom, 0) - 1, cell = view.state.doc.nodeAt(pos);
        if (!cell?.attrs.formula || cell.childCount !== 1 || cell.firstChild.type.name !== "paragraph") return false;
        event.preventDefault();
        view.dispatch(view.state.tr.setMeta(editing, { pos, formula: cell.attrs.formula }));
        const input = view.nodeDOM(pos)?.querySelector(".docCellFormulaInput");
        input?.focus({ preventScroll: true });
        input?.select();
        return true;
      },
    },
    decorations(state) {
      const active = editing.getState(state);
      if (!active) return null;
      return DecorationSet.create(state.doc, [Decoration.widget(active.pos + 1,
        view => formulaInput(view, active.formula),
        { side: -1, key: active.formula, stopEvent: () => true, ignoreSelection: true })]);
    },
  },
});
