import { DOMSerializer, Fragment, Slice } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { addColumn, addRow, CellSelection, mergeCells, removeColumn, removeRow, splitCell, TableMap, tableNodeTypes } from "@tiptap/pm/tables";
import { Decoration } from "@tiptap/pm/view";
import { cellIndices, tableCellLimit } from "../../shared/table-cells.mjs";
import { documentFormulaPlugin, rebaseTableFormulas } from "./document-cell-formulas";
import { editOnlineFileBody } from "../../shared/online-file-edit.mjs";
import { documentCellInput } from "../../shared/document-cell-formulas.mjs";

export function previewCellFormulas(fileId, base, proposals, targets, edits, decorations) {
  const state = EditorState.create({doc:base, plugins:[documentFormulaPlugin]});
  const tr = state.tr;
  editOnlineFileBody(fileId, base, edits, (from,to,content) => {
    if (typeof content === "string") tr.insertText(content,from,to);
    else tr.replaceRange(from,to,content);
  });
  const pending = [];
  for (const {target,formula} of proposals) {
    const field = targets.get(target);
    if (!field) continue;
    const pos = field.start - 2, cell = base.nodeAt(pos);
    if (cell.attrs.formula === formula) continue;
    const at = tr.mapping.map(pos);
    tr.setNodeAttribute(at,"cellType",null).setNodeAttribute(at,"formula",formula);
    pending.push({pos, cell, field, formula});
  }
  const result = state.applyTransaction(tr);
  for (const {pos,cell,field,formula} of pending) {
    const at = result.transactions.reduce((point, step) => step.mapping.map(point),pos);
    const next = result.state.doc.nodeAt(at);
    const prior = documentCellInput(field.text, cell.attrs.cellType, cell.attrs.formula);
    if (typeof prior.value === "number" && prior.value === documentCellInput(next.textContent).value) continue;
    const end = field.start + field.text.length;
    if (end > field.start) decorations.push(Decoration.inline(field.start,end,{"data-inline-delta":"remove"}));
    decorations.push(Decoration.widget(end, () => {
      const added = document.createElement("span");
      added.className = "completionAddition";
      added.dataset.inlineDelta = "add";
      added.textContent = next.textContent || formula;
      added.title = formula;
      return added;
    }, {side:1, ignoreSelection:true}));
    edits.push({range:{fileId,base,from:pos,to:pos+cell.nodeSize}, content:new Slice(Fragment.from(next),0,0)});
  }
}

function cellPosition(map, address) {
  const {row,column} = cellIndices(address);
  if (column >= map.width || row >= map.height) throw Error("单元格超出预览表格");
  return map.map[row * map.width + column] + 1;
}

function paragraph(schema, text) {
  return schema.nodes.paragraph.create(null, text ? schema.text(text) : null);
}

function newTable(schema, {headers, rows = []}) {
  const {table, row, cell, header_cell} = tableNodeTypes(schema);
  if (!headers.length || headers.length * (rows.length + 1) > tableCellLimit ||
      rows.some(r => r.length !== headers.length)) throw Error("新表的行列尺寸无效");
  return table.createChecked(null, [headers, ...rows].map((values,i) =>
    row.createChecked(null, values.map(value => (i ? cell : header_cell).createChecked(null, paragraph(schema,value))))));
}

// Run the editor's table commands on an isolated copy. Every changed position must be writable.
function changeTable(state, op, floor) {
  const apply = tr => {
    for (const step of tr.steps) step.getMap().forEach(start => {
      if (start < floor) throw Error("该行列操作会修改光标前的内容");
    });
    state = state.apply(tr);
  };
  const grid = () => {
    const table = state.doc.firstChild;
    return {table, map:TableMap.get(table), tableStart:1};
  };
  const {map} = grid(), pos = cellPosition(map,op.cell);
  const rect = map.findCell(pos - 1);
  if (op.op === "merge_cells" || op.op === "split_cell") {
    const selection = CellSelection.create(state.doc, pos, op.end ? cellPosition(map,op.end) : pos);
    state = state.apply(state.tr.setSelection(selection));
    const command = op.op === "merge_cells" ? mergeCells : splitCell;
    if (!command(state, apply)) throw Error("选中的单元格无法合并或拆分");
    return state;
  }
  const rows = op.op.endsWith("_rows"), insert = op.op.startsWith("insert_"), count = op.count ?? 1;
  const fn = {insert_rows:addRow, insert_columns:addColumn, delete_rows:removeRow, delete_columns:removeColumn}[op.op];
  const size = rows ? map.height : map.width;
  const start = rows ? rect.top : rect.left;
  const at = insert && op.side === "after" ? (rows ? rect.bottom : rect.right) : start;
  if (!fn || !Number.isSafeInteger(count) || count < 1 ||
      (insert ? (size + count) * (rows ? map.width : map.height) > tableCellLimit : at + count > size || count === size))
    throw Error("新增或删除的行列超出范围");
  for (let i = 0; i < count; i++) {
    const tr = state.tr;
    fn(tr, grid(), at + (insert ? i : 0));
    rebaseTableFormulas(tr, 1, {op:op.op, at:at + (insert ? i : 0) + 1});
    apply(tr);
  }
  if (op.values) {
    const {map,table} = grid();
    if (!insert || op.values.length > (rows ? count : map.height) ||
        op.values.some(r => r.length > (rows ? map.width : count))) throw Error("内容超过新增行列的范围");
    const tr = state.tr;
    op.values.forEach((values,r) => values.forEach((value,c) => {
      if (!value) return;
      const offset = map.map[(r + (rows ? at : 0)) * map.width + c + (rows ? 0 : at)];
      const node = table.nodeAt(offset);
      if (node.attrs.rowspan > 1 || node.attrs.colspan > 1 || node.textContent)
        throw Error("新增内容与现有单元格重叠");
      const position = tr.mapping.map(offset + 2);
      tr.replaceWith(position, position + node.content.size, paragraph(state.schema,value));
    }));
    apply(tr);
  }
  return state;
}

function anchorPosition(doc, op, spans, targets) {
  const span = spans.find(s => s.id === op.anchor && s.complete);
  if (span) return op.side === "before" ? span.start : span.after;
  const target = targets.find(t => t.key === op.anchor);
  if (target) {
    const pos = doc.resolve(target.start);
    if (!pos.parent.isTextblock) return pos.pos;
    if (op.side === "before" && pos.parentOffset === 0) return pos.before();
    if (op.side === "after" && pos.parentOffset + target.text.length === pos.parent.content.size) return pos.after();
  }
  throw Error("新表的插入位置超出本次可编辑范围");
}

export function previewTables({fileId, base, cursor, spans = [], targets, operations, edits, decorations}) {
  const {schema} = base.type, serializer = DOMSerializer.fromSchema(schema);
  const pending = new Map();
  const add = (from, to, node) => {
    const range = {fileId, base, from, to};
    if (to > from) decorations.push(Decoration.node(from,to,{"data-inline-delta":"remove"}));
    if (node) {
      decorations.push(Decoration.widget(to, () => {
        const dom = serializer.serializeNode(node);
        dom.dataset.inlineDelta = "add";
        dom.classList.add("completionAddition");
        return dom;
      }, {side:-1, ignoreSelection:true}));
    }
    edits.push({range,content:node ? new Slice(Fragment.from(node),0,0) : Slice.empty});
  };
  for (const op of operations) {
    if (op.op === "create_table") {
      const at = anchorPosition(base,op,spans,targets), pos = base.resolve(at);
      if (at < cursor || !pos.parent.canReplaceWith(pos.index(),pos.index(),tableNodeTypes(schema).table))
        throw Error("此处无法插入完整表格");
      add(at,at,newTable(schema,op));
    } else {
      const span = spans.find(s => s.id === op.table && s.complete);
      if (!span) throw Error("表格超出本次可编辑范围");
      if (!pending.has(span)) pending.set(span,[]);
      pending.get(span).push(op);
    }
  }
  for (const [span,ops] of pending) {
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
    const deleting = ops.some(op => op.op === "delete_table");
    if (deleting && (span.start < cursor || ops.length > 1 || inside.length)) throw Error("删除表格与其他编辑冲突");
    if (!deleting) for (const op of ops) state = changeTable(state,op,cursor - span.start);
    add(span.start,span.after,deleting ? null : state.doc.firstChild);
  }
}
