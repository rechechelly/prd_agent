import { arr, bool, compile, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { maxCompletionChanges } from "../../shared/completion-targets.mjs";
import { cellIndices, tableCellLimit } from "../../shared/table-cells.mjs";
import { checkCompletionBounds, inCompletionBounds } from "./completion-scope.mjs";
import { workbookRangeUpdates } from "../../shared/workbook.mjs";
import { calculateCell, missingAmountInputs, parseAmount } from "./table-calculation.mjs";
import { axisOperations, calc, cell, columnOperations } from "../workspace/table-operation-schema.mjs";
import { workbookFillSeries } from "../workspace/spreadsheet.mjs";

const text = str();
const target = str({description:"本次快照 targets 中的标识，保留表编号前缀。"});
const missing = arr(str(), {minItems:1,maxItems:128});
const change = obj({target, old_text:opt(str({description:"仅替换局部时，逐字复制目标内的唯一片段。省略则替换该目标展示的全部 text。空字符串表示插入。"})), new_text:text});
const numericChange = obj({target, calc, old_text:opt(text),
  new_text:opt(str({description:"表后汇总的正文模板，用 {{value}} 表示由公式算出的数值；单元格计算省略此字段。"}))});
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
      cells:arr(union([{value},{formula},{calc},{missing}].map(fields => obj({cell,...fields}))), {minItems:1,maxItems:tableCellLimit})});
    const fills = [{value},{formula},{series:workbookFillSeries}].map(fields =>
      obj({op:oneOf(["fill_range"]),table,range:str(),only_empty:opt(bool()),...fields}));
    const rows = input.structureTables?.length ? axisOperations(["rows"],{values:opt(insertValues)}) : [];
    return {name:"edit_online_table",
      description:`只预览当前表格的可写单元格。离散值或公式用 set_cells；连续区域用 fill_range，传重复 value、左上格 formula 或等差/循环 series。相对公式引用自动平移；only_empty 仅填空格。单次可预览 ${tableCellLimit} 格。静态计算可用 calc 或 calculate_column。无改动传空 operations。`,
      parameters:obj({id,operations:arr(union([set,...fills,...columnOperations,...rows]))})};
  }
  const code = typeof input.codeLanguage === "string";
  return {name:"edit_online_file",
    description:"在当前文件的可编辑目标批量预览替换和插入。old_text 为空时插入，按目标的 append 约定定位。可用空 list 表示无改动。" +
      (code ? "使用当前代码语言。" : "正文用 Markdown，新表用管道表。可同时编辑后文的表格和段落，正文数值汇总可用 {{value}} 配合 calc。"),
    parameters:obj({id,list:arr(code ? change : documentChange,{maxItems:maxCompletionChanges})})};
}

export function documentCompletionTools(input) {
  return [{type:"function",function:completionTool(input)}];
}

function invalid(message) { throw RangeError(message); }

function columnCalculations(column, calc, table, writable) {
  // On a one-detail-row table, B and B2 designate exactly the same operand.
  const columns = calc.refs.map(ref => table.height === 2 && typeof ref === "string" ? ref.replace(/^([A-Z]+)2$/, "$1") : ref);
  const operands = columns.filter(ref => typeof ref === "string");
  if (!operands.length || operands.some(ref => !/^[A-Z]{1,3}$/.test(ref) || ref === column ||
      cellIndices(ref + "1").column >= table.width)) invalid("同行计算须引用其他有效列");
  const proposals = [];
  for (const [cell,text] of writable) {
    const row = cell.slice(column.length);
    const refs = columns.map(ref => typeof ref === "string" ? ref + row : ref);
    const plan = {...calc,refs};
    if (missingAmountInputs(table,cell,refs,true)) {
      if (!text) proposals.push({target:cell,missing:refs});
      continue;
    }
    try {
      const old = parseAmount(text);
      if (text && !old && text !== "数据缺失") continue;
      const value = parseAmount(calculateCell(plan,table,cell,true));
      if (!old || !old.value.eq(value.value) || old.unit !== value.unit) proposals.push({target:cell,calc:plan});
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return proposals;
}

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
  const changes = [], tables = [], cellEdits = new Map(), calculated = new Map();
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
    if (edit.calc || edit.missing) {
      changes.push(edit.calc ? {target:key,calc:edit.calc} : {target:key,missing:edit.missing});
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
    } else if (op.op === "format_dates" || op.op === "calculate_column") {
      const populatedRows = new Set(Object.keys(cellContext.cells).map(key => key.match(/\d+$/)[0]));
      for (const row of populatedRows) if (row !== "1") editableCell(op.column + row);
      const writable = [...fields.keys()].filter(key => key.replace(/\d+$/, "") === op.column && key !== op.column+"1")
        .map(key => [key, table.cells[key]]);
      if (!writable.length) invalid("该列没有可完整编辑的数据格");
      if (op.op === "format_dates") changes.push({target:op.column,format:op.format,example_year:op.example_year});
      else for (const item of columnCalculations(op.column,op.calc,table,writable)) {
        if (calculated.has(item.target)) invalid("同一单元格存在多个列计算");
        calculated.set(item.target,item);
      }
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
    calculated.delete(target);
  }
  for (const [key, edit] of calculated) if (!cellEdits.has(key)) changes.push(edit);
  return {changes, ...(cellEdits.size && {cellEdits:[...cellEdits.values()]}), ...(tables.length && {tables})};
}
