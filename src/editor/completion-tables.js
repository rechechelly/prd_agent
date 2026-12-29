import { ui } from "../i18n.js";
import { DOMSerializer, Fragment, Slice } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { addRow, removeRow, TableMap } from "@tiptap/pm/tables";
import { Decoration } from "@tiptap/pm/view";
import { cellAddress, cellIndices, tableCellLimit } from "../../shared/table-cells.mjs";
import { documentFormulaPlugin, documentFormulaReader, rebaseTableFormulas } from "./document-cell-formulas";
import { editOnlineFileBody } from "../../shared/online-file-edit.mjs";
import { documentCellInput } from "../../shared/document-cell-formulas.mjs";

export function previewCellEdits(fileId, base, proposals, targets, edits, decorations) {
  const state = EditorState.create({doc:base, plugins:[documentFormulaPlugin]});
  const tr = state.tr;
  editOnlineFileBody(fileId, base, edits, (from,to,content) => {
    if (typeof content === "string") tr.insertText(content,from,to);
    else tr.replaceRange(from,to,content);
  });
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

function cellPosition(map, address) {
  const {row,column} = cellIndices(address);
  if (column >= map.width || row >= map.height) throw Error(ui("单元格超出预览表格"));
  return map.map[row * map.width + column] + 1;
}

function paragraph(schema, text) {
  return schema.nodes.paragraph.create(null, text ? schema.text(text) : null);
}

// Run the editor's table commands on an isolated copy. Every changed position must be writable.
function changeTable(state, op, floor, formulas) {
  const apply = tr => {
    for (const step of tr.steps) step.getMap().forEach(start => {
      if (start < floor) throw Error(ui("该行操作会修改光标前的内容"));
    });
    state = state.apply(tr);
  };
  const grid = () => {
    const table = state.doc.firstChild;
    return {table, map:TableMap.get(table), tableStart:1};
  };
  const {map} = grid(), pos = cellPosition(map,op.cell);
  const rect = map.findCell(pos - 1);
  const insert = op.op === "insert_rows", count = op.count ?? 1;
  const at = insert && op.side === "after" ? rect.bottom : rect.top;
  if ((!insert && op.op !== "delete_rows") || !Number.isSafeInteger(count) || count < 1 ||
      (insert ? (map.height + count) * map.width > tableCellLimit : at + count > map.height || count === map.height))
    throw Error(ui("新增或删除的行超出范围"));
  // Keep proposed formula addresses aligned with the final preview. Skip removed rows.
  for (const cell of formulas) {
    if (cell.row < at) continue;
    if (insert) cell.row += count;
    else cell.row = cell.row < at + count ? -1 : cell.row - count;
  }
  for (let i = 0; i < count; i++) {
    const tr = state.tr;
    const row = at + (insert ? i : 0);
    if (insert) addRow(tr,grid(),row);
    else removeRow(tr,grid(),row);
    rebaseTableFormulas(tr,1,{op:op.op,at:row+1});
    apply(tr);
  }
  if (op.values) {
    const {map,table} = grid();
    if (!insert || op.values.length > count || op.values.some(row => row.length > map.width))
      throw Error(ui("内容超过新增行的范围"));
    const tr = state.tr;
    op.values.forEach((values,r) => values.forEach((value,c) => {
      if (!value) return;
      const offset = map.map[(r + at) * map.width + c], node = table.nodeAt(offset);
      if (node.attrs.rowspan > 1 || node.attrs.colspan > 1 || node.textContent)
        throw Error(ui("新增内容与现有单元格重叠"));
      const position = tr.mapping.map(offset + 2);
      tr.replaceWith(position, position + node.content.size, paragraph(state.schema,value));
    }));
    apply(tr);
  }
  return state;
}

export function previewTables({fileId,base,cursor,spans,operations,edits,decorations,formulas = []}) {
  const {schema} = base.type, serializer = DOMSerializer.fromSchema(schema);
  const span = spans?.find(s => s.complete && operations.every(op => op.table === s.id));
  if (!span) throw Error(ui("表格超出本次可编辑范围"));
  const table = base.nodeAt(span.start);
  let state = EditorState.create({doc:schema.topNodeType.create(null,table), plugins:[documentFormulaPlugin]});
  const inside = edits.filter(({range}) => range.from > span.start && range.to < span.after);
  // Text suggestions use the original coordinates, including when rows are subsequently inserted.
  const tr = state.tr;
  for (const edit of inside.sort((a,b) => b.range.from - a.range.from)) {
    const from = edit.range.from - span.start, to = edit.range.to - span.start;
    if (typeof edit.content === "string") tr.insertText(edit.content,from,to);
    else tr.replaceRange(from,to,edit.content);
  }
  state = state.apply(tr);
  for (const edit of inside) edits.splice(edits.indexOf(edit),1);
  for (let i = decorations.length - 1; i >= 0; i--)
    if (decorations[i].from > span.start && decorations[i].to < span.after) decorations.splice(i,1);
  for (const op of operations) state = changeTable(state,op,cursor - span.start,formulas);
  const node = state.doc.firstChild;
  decorations.push(Decoration.node(span.start,span.after,{"data-inline-delta":"remove"}));
  decorations.push(Decoration.widget(span.after,() => {
    const dom = serializer.serializeNode(node);
    dom.dataset.inlineDelta = "add";
    dom.classList.add("completionAddition");
    return dom;
  }, {side:-1,ignoreSelection:true}));
  edits.push({range:{fileId,base,from:span.start,to:span.after},content:new Slice(Fragment.from(node),0,0)});
}
