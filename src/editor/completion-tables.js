import { Fragment, Slice } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { Decoration } from "@tiptap/pm/view";
import { cellAddress, cellIndices } from "../../shared/table-cells.mjs";
import { documentFormulaPlugin, documentFormulaReader } from "./document-cell-formulas";
import { documentCellInput } from "../../shared/document-cell-formulas.mjs";

export function previewCellEdits(fileId, base, proposals, targets, edits, decorations) {
  const state = EditorState.create({doc:base, plugins:[documentFormulaPlugin]});
  const tr = state.tr;
  const pending = [], formulas = [];
  for (const {target,formula,value} of proposals) {
    const field = targets.get(target);
    if (!field) continue;
    const pos = field.start - 2, cell = base.nodeAt(pos);
    const prior = documentCellInput(field.text,cell.attrs.cellType,cell.attrs.formula);
    if (formula ? prior.formula === formula : !prior.formula && prior.value === value) continue;
    const at = tr.mapping.map(pos);
    if (formula) {
      formulas.push(cellIndices(target));
      tr.setNodeAttribute(at,"cellType",null).setNodeAttribute(at,"formula",formula);
    } else {
      const text = value == null ? "" : String(value);
      const type = typeof value === "string" ? "text" : typeof value;
      const content = text ? base.type.schema.text(text,cell.firstChild.firstChild?.marks) : [];
      tr.setNodeAttribute(at,"formula",null).setNodeAttribute(at,"cellType",value == null ? null : type);
      tr.replaceWith(at+2,at+2+field.text.length,content);
    }
    pending.push({pos,cell,field,formula});
  }
  const result = state.applyTransaction(tr);
  for (const {pos,cell,field,formula} of pending) {
    const at = result.transactions.reduce((point, step) => step.mapping.map(point),pos);
    const next = result.state.doc.nodeAt(at);
    const end = field.start + field.text.length;
    if (end > field.start) decorations.push(Decoration.inline(field.start,end,{"data-inline-delta":"remove"}));
    decorations.push(Decoration.widget(end, () => {
      const added = document.createElement("span");
      added.className = "completionAddition";
      added.dataset.inlineDelta = "add";
      added.textContent = formula && field.text === next.textContent ? formula : next.textContent || formula || "";
      if (formula) added.title = formula;
      return added;
    }, {side:1, ignoreSelection:true}));
    edits.push({range:{fileId,base,from:pos,to:pos+cell.nodeSize}, content:new Slice(Fragment.from(next),0,0)});
  }
  return formulas;
}

// A formula can legitimately return the text "#DIV/0!". Use the evaluator's error field.
export function previewFormulaWarning(doc, span, formulas) {
  if (!formulas.length) return "";
  const describe = documentFormulaReader(doc.nodeAt(span.start));
  for (const {row,column} of formulas) {
    if (row < 0) continue;
    const address = cellAddress(row+1,column+1);
    const {error} = describe(address);
    if (error) return `⚠ ${span.id}!${address} ${error} · `;
  }
  return "";
}
