import { arr, bool, compile, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { maxCompletionChanges } from "../../shared/completion-targets.mjs";
import { cellIndices, tableCellLimit } from "../../shared/table-cells.mjs";
import { checkCompletionBounds, inCompletionBounds } from "./completion-scope.mjs";
import { codeCompletionToolName } from "./code-completion.mjs";
import { workbookRangeUpdates } from "../../shared/workbook.mjs";
import { axisOperations, cell, formatDatesOperation } from "../workspace/table-operation-schema.mjs";
import { workbookFillSeries } from "../workspace/spreadsheet.mjs";

const text = str();
const target = str({description:"Identifier from targets in this snapshot, including any table prefix."});
const missing = arr(str(), {minItems:1,maxItems:128});
const change = obj({target, old_text:opt(str({description:"For partial edits copy an exact unique substring. Omit for the entire visible target. Empty string inserts."})), new_text:text});
const calc = obj({
  op:oneOf(["sum","difference","product","quotient","average","value"]),
  refs:arr(union([str(),num()]), {minItems:1,maxItems:128}), unit:opt(str()),
});
const numericChange = obj({target, calc, old_text:opt(text),
  new_text:opt(str({description:"Summary template using {{value}} for the calculated result. Omit for cells."}))});
const documentChange = union([change, numericChange, obj({target, missing})]);
const formula = str({pattern:"^=", minLength:2, maxLength:8192});
const value = union([text, num(), bool()]);
const insertValues = arr(arr(text, {maxItems:tableCellLimit}), {maxItems:tableCellLimit});

export function proseAnchor(key, input) {
  return (input.table || input.tables ? /^p(?:[1-9]\d*|After)$/ : /^L[1-9]\d*$/).test(key);
}

function completionTool(input) {
  const id = input.doc ? str({enum:[input.doc]}) : opt(str());
  if (input.cellContext) {
    const table = str({enum:[input.cellContext.table]});
    const set = obj({op:oneOf(["set_cells"]),table,
      cells:arr(union([{value},{formula},{missing}].map(fields => obj({cell,...fields}))), {minItems:1,maxItems:tableCellLimit})});
    const fills = [{value},{formula},{series:workbookFillSeries}].map(fields =>
      obj({op:oneOf(["fill_range"]),table,range:str(),only_empty:opt(bool()),...fields}));
    const rows = input.structureTables?.length ? axisOperations(["rows"],{values:opt(insertValues)}) : [];
    return {name:"edit_online_table",
      description:`Preview writable cells in this table only. Use set_cells for distinct values or formulas. For repeated value, top-left formula or linear/cyclic series use fill_range. Relative references shift. only_empty preserves existing cells. Limit ${tableCellLimit} cells. Empty operations means no change.`,
      parameters:obj({id,operations:arr(union([set,...fills,formatDatesOperation,...rows]))})};
  }
  const code = typeof input.codeLanguage === "string";
  const hasTables = !code && (input.table || input.tables?.length || input.referenceTables?.length);
  return {name:code ? codeCompletionToolName(input) : "edit_online_file",
    description:"Preview replacements and insertions across editable targets. An empty old_text inserts according to append. Use an empty list for no change. " +
      (code ? "Match the source language." : hasTables ? "Use Markdown and pipe tables. Edit later tables and prose together. Use {{value}} with calc for numeric summaries." :
        "For insertions new_text contains only the missing fragment, excluding all existing text on both sides."),
    parameters:obj({id,list:arr(hasTables ? documentChange : change,{maxItems:maxCompletionChanges})})};
}

export function documentCompletionTools(input) {
  return [{type:"function",function:completionTool(input)}];
}

function invalid(message) { throw RangeError(message); }

export function documentToolChanges(calls, input, resolveCell) {
  if (!Array.isArray(calls) || calls.length !== 1 || calls[0]?.type !== "function") invalid("补全需要恰好一次函数调用");
  const {name, arguments:raw} = calls[0].function ?? {};
  const definition = completionTool(input);
  if (definition.name !== name || typeof raw !== "string") invalid("无效的补全工具或参数");
  const args = JSON.parse(raw);
  if (!compile(definition.parameters).check(args) || (input.doc && args.id !== input.doc)) invalid("补全参数或文件 id 无效");
  const fields = new Map((input.targets || []).map(t => [t.key,t]));
  if (input.cellContext) return cellToolChanges(args.operations,input,fields,resolveCell);
  const changes = [];
  for (const edit of args.list) {
    if (!fields.has(edit.target)) invalid("目标超出可编辑范围");
    if (edit.calc || edit.missing) {
      if (edit.calc && (edit.target === "pAfter" || input.referenceTables?.length && proseAnchor(edit.target,input)))
        changes.push({target:edit.target,old_text:edit.old_text ?? "",new_text:edit.new_text ?? "{{value}}",calc:edit.calc});
      else {
        const [id,local] = edit.target.split(".");
        const cells = local ? input.tables?.find(t => t.id === id)?.cells : input.table?.cells;
        if (!cells || cells[local ?? id] !== fields.get(edit.target).text || edit.new_text || edit.old_text)
          invalid("计算需要可完整编辑的单元格");
        changes.push(edit.calc ? {target:edit.target,calc:edit.calc} : edit);
      }
    } else changes.push({...edit, old_text:edit.old_text ?? fields.get(edit.target).text});
  }

  return {changes};
}

function cellToolChanges(operations, input, fields, resolveCell) {
  const {table, cellContext} = input;
  const changes = [], tables = [], cellEdits = new Map();
  let remaining = tableCellLimit, height = table.height, outside;
  function editableCell(key) {
    if (fields.has(key)) return fields.get(key);
    const field = resolveCell?.(key);
    if (field) {
      fields.set(key,field);
      input.targets.push(field);
      table.cells[key] = field.text;
    }
    return field;
  }
  function propose(key, edit, onlyEmpty) {
    if (--remaining < 0) invalid("超过单次可预览的单元格数量");
    const field = editableCell(key);
    if (!field && !inCompletionBounds(cellContext,key)) {
      outside ??= key;
      return;
    }
    if (!field || table.cells[key] !== field.text) invalid(`单元格 ${key} 无法在当前快照中安全编辑`);
    if (onlyEmpty && (field.text.trim() || cellContext.cells[key]?.formula)) return;
    if (edit.missing) {
      changes.push({target:key,missing:edit.missing});
    } else {
      if (cellEdits.has(key)) invalid("同一单元格存在多项修改");
      const content = edit.formula ? {formula:edit.formula} : {value:edit.value};
      cellEdits.set(key,{target:key,old_text:field.text,...content});
    }
  }
  for (const op of operations) {
    if (op.table !== table.id) invalid("表格超出本次快照");
    if (op.op === "set_cells") {
      for (const edit of op.cells) propose(edit.cell,edit,false);
    } else if (op.op === "fill_range") {
      for (const edit of workbookRangeUpdates(op,remaining)) propose(edit.address,edit,op.only_empty);
    } else if (op.op === "format_dates") {
      const populatedRows = new Set(Object.keys(cellContext.cells).map(key => key.match(/\d+$/)[0]));
      for (const row of populatedRows) if (row !== "1") editableCell(op.column + row);
      if (![...fields.keys()].some(key => key.replace(/\d+$/, "") === op.column && key !== op.column + "1"))
        invalid("该列没有可完整编辑的数据格");
      changes.push({target:op.column,format:op.format,example_year:op.example_year});
    } else {
      const {row,column} = cellIndices(op.cell), count = op.count ?? 1;
      const insert = op.op === "insert_rows", at = row + (insert && op.side === "after" ? 1 : 0);
      if (column >= table.width || row >= height || at < cellContext.writable.top || (!insert && at + count > height))
        invalid("只能增删光标行之后的完整行");
      height += insert ? count : -count;
      if (height * table.width > tableCellLimit) invalid("新增后超过可预览的表格大小");
      tables.push(op);
    }
  }
  if (outside) {
    const cellsOnly = operations.every(op => op.op === "set_cells" || op.op === "fill_range");
    const includesCursor = cellEdits.has(cellContext.cursor) || changes.some(edit => edit.target === cellContext.cursor);
    checkCompletionBounds(cellContext,outside,cellsOnly && includesCursor);
  }
  for (const {target} of changes) {
    if (cellEdits.has(target)) invalid("同一单元格存在多项修改");
  }
  return {changes, ...(cellEdits.size && {cellEdits:[...cellEdits.values()]}), ...(tables.length && {tables})};
}
