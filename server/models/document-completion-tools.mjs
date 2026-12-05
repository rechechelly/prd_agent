import { arr, compile, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { maxCompletionChanges } from "../../shared/completion-targets.mjs";
import { cellIndices, tableCellLimit } from "../../shared/table-cells.mjs";
import { workbookRangeUpdates } from "../../shared/workbook.mjs";
import { calculateCell, missingAmountInputs, parseAmount, referenceCells } from "./table-calculation.mjs";
import { axisOperations, calc, cell, columnOperations, createTableOperation, structureOperations, table } from "../workspace/table-operation-schema.mjs";

const text = str();
const target = str({description:"本次快照 targets 中的标识，保留表编号前缀。"});
const missing = arr(str(), {minItems:1,maxItems:128});
const change = obj({target, old_text:opt(str({description:"仅替换局部时，逐字复制目标内的唯一片段。省略则替换该目标展示的全部 text。空字符串表示插入。"})), new_text:text});
const numericChange = obj({target, calc, old_text:opt(text),
  new_text:opt(str({description:"表后汇总的正文模板，用 {{value}} 表示由公式算出的数值；单元格计算省略此字段。"}))});
const documentChange = union([change, numericChange, obj({target, missing})]);
const formula = str({pattern:"^=", minLength:2, maxLength:8192});
const fillFormula = obj({op:oneOf(["fill_range"]), table, range:str(), formula});
const cellChanges = [obj({cell,text}), obj({cell,calc}), obj({cell,missing})];
const setCells = (limit = {}, formulas = false) => obj({op:oneOf(["set_cells"]), table,
  cells:arr(union(formulas ? [...cellChanges,obj({cell,formula})] : cellChanges), {minItems:1,...limit})});
const insertValues = arr(arr(text, {maxItems:tableCellLimit}), {maxItems:tableCellLimit});
const structures = structureOperations({values:opt(insertValues)});
const rows = axisOperations(["rows"],{values:opt(insertValues)});
const create = createTableOperation({
  anchor:str({pattern:"^(?:[LT][1-9]\\d*|p(?:[1-9]\\d*|After))$"}),
  side:oneOf(["before","after"]),
}, text);

export function proseAnchor(key, input) {
  return (input.table || input.tables ? /^p(?:[1-9]\d*|After)$/ : /^L[1-9]\d*$/).test(key);
}

function definitions(input) {
  const code = typeof input.codeLanguage === "string";
  const id = input.doc ? str({enum:[input.doc]}) : opt(str());
  if (input.cellContext) return [{
    name:"edit_online_table",
    description:"在本表可写范围内预览编辑。可重算的金额、汇总等用 set_cells 的 formula；相邻格共享公式用 fill_range，formula 是左上格的 Excel 公式，相对引用自动平移；编辑器会验算并保留相同的数值。静态结果可用 calc 或 calculate_column。无改动时返回空 operations。",
    parameters:obj({id,operations:arr(union([setCells({},true),fillFormula,...columnOperations,...(input.structureTables?.length ? rows : [])]))}),
  }];
  const list = arr(code ? change : documentChange, {maxItems:maxCompletionChanges});
  const tools = [{
    name:"edit_online_file",
    description:"在当前文件的可编辑目标批量预览替换和插入。old_text 为空时插入，按目标的 append 约定定位。可用空 list 表示无改动。" +
      (code ? "" : "可同时计算单元格和续写正文；pAfter 的 new_text 可用 {{value}} 配合 calc 做汇总。"),
    parameters:obj({id,list}),
  }];
  if (code) return tools;
  const withTable = !!(input.table || input.tables?.length);
  const structural = !!input.structureTables?.length;
  const withAnchor = input.targets?.some(t => proseAnchor(t.key,input));
  const operations = [...(withTable ? [setCells({maxItems:maxCompletionChanges}), ...columnOperations] : []),
    ...(structural ? structures : []), ...(structural || withAnchor ? [create] : [])];
  if (operations.length) tools.push({
    name:"edit_online_table",
    description:"一次预览多表操作，可附 changes 同时编辑正文。明确要求在已有合计标签后汇总本批完整表格时，编辑器会根据各表同列明细联动预览该合计；调整或筛选口径须提供相应公式。set_cells 的坐标相对 table；calculate_column 的 refs 传同行列字母或数字常量。format_dates 按列转换。已有格的修改按原快照定位。结构操作仅用于 structureTables；新增行列可在 values 传按行排列的新内容。新表用 anchor 和 side 定位，anchor 取正文目标或完整表编号。",
    parameters:obj({id, operations:arr(union(operations), {minItems:1,maxItems:maxCompletionChanges}), changes:opt(list)}),
  });
  return tools;
}

export function documentCompletionTools(input) {
  return definitions(input).map(definition => ({type:"function",function:definition}));
}

function invalid(message) { throw RangeError(message); }

function columnCalculations(column, calc, table, writable, prefix) {
  // On a one-detail-row table, B and B2 designate exactly the same operand.
  const columns = calc.refs.map(ref => table.height === 2 && typeof ref === "string" ? ref.replace(/^([A-Z]+)2$/, "$1") : ref);
  const operands = columns.filter(ref => typeof ref === "string");
  if (!operands.length || operands.some(ref => !/^[A-Z]{1,3}$/.test(ref) || ref === column ||
      cellIndices(ref + "1").column >= table.width)) invalid("同行计算须引用其他有效列");
  const proposals = [];
  for (const [cell,text] of writable) {
    const row = cell.slice(column.length);
    const refs = columns.map(ref => typeof ref === "string" ? ref + row : ref);
    const target = prefix + cell;
    const plan = {...calc,refs};
    if (missingAmountInputs(table,cell,refs,true)) {
      if (!text) proposals.push({target,missing:refs});
      continue;
    }
    try {
      const old = parseAmount(text);
      if (text && !old && text !== "数据缺失") continue;
      const value = parseAmount(calculateCell(plan,table,cell,true));
      if (!old || !old.value.eq(value.value) || old.unit !== value.unit) proposals.push({target,calc:plan});
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return proposals;
}

export function documentToolChanges(calls, input, resolveCell) {
  if (!Array.isArray(calls) || calls.length !== 1 || calls[0]?.type !== "function") invalid("补全需要恰好一次函数调用");
  const {name, arguments:raw} = calls[0].function ?? {};
  const definition = definitions(input).find(t => t.name === name);
  if (!definition || typeof raw !== "string") invalid("无效的补全工具或参数");
  const args = JSON.parse(raw);
  if (!compile(definition.parameters).check(args) || (input.doc && args.id !== input.doc)) invalid("补全参数或文件 id 无效");
  const fields = new Map((input.targets || []).map(t => [t.key,t]));
  function editableCell(key) {
    if (fields.has(key)) return fields.get(key);
    const field = resolveCell?.(key);
    if (field) {
      fields.set(key,field);
      input.targets.push(field);
      input.table.cells[key] = field.text;
    }
    return field;
  }
  const changes = [], tables = [], formulas = new Map(), columnChanges = new Map();
  let formulaBudget = tableCellLimit;
  function proposeFormula(address, expression) {
    if (--formulaBudget < 0) invalid("公式补全超过单次可预览的单元格数量");
    const field = editableCell(address);
    if (!field) invalid("公式位置超出本次可编辑范围");
    const entry = input.cellContext.cells[address];
    if (entry?.formula === expression) return;
    if (formulas.has(address)) invalid("同一单元格存在多项公式修改");
    formulas.set(address, {target:address,old_text:field.text,formula:expression});
  }
  let height = input.table?.height;
  for (const edit of args.list ?? args.changes ?? []) {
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

  for (const op of args.operations ?? []) {
    const table = (input.tables ?? (input.table ? [input.table] : [])).find(t => (t.id ?? "T1") === op.table);
    const prefix = input.tables ? op.table + "." : "";
    if (op.op === "create_table") {
      if (!op.side || !(fields.has(op.anchor) && proseAnchor(op.anchor,input) || input.structureTables?.includes(op.anchor)))
        invalid("新表需要一个可预览的插入位置");
      if (op.headers.length * (1 + (op.rows?.length ?? 0)) > tableCellLimit ||
          op.rows?.some(row => row.length !== op.headers.length)) invalid("新表行列尺寸无效");
      tables.push(op);
      continue;
    }
    if (!table) invalid("表格超出本次快照");
    if (op.op === "set_cells") {
      for (const {cell,text,calc,missing,formula} of op.cells) {
        const target = prefix + cell, field = editableCell(target);
        if (!field || table.cells[cell] !== field.text) invalid("单元格超出本次可编辑范围");
        if (formula) proposeFormula(cell,formula);
        else changes.push(calc ? {target,calc} : missing ? {target,missing} : {target,old_text:field.text,new_text:text});
      }
    } else if (op.op === "fill_range") {
      for (const item of workbookRangeUpdates(op,formulaBudget)) proposeFormula(item.address,item.formula);
    } else if (op.op === "format_dates" || op.op === "calculate_column") {
      if (resolveCell) {
        const populatedRows = new Set(Object.keys(input.cellContext.cells).map(key => key.match(/\d+$/)[0]));
        for (const row of populatedRows) if (row !== "1") editableCell(op.column + row);
      }
      const writable = Object.entries(table.cells).filter(([cell,value]) =>
        cell.replace(/\d+$/,"") === op.column && cell !== op.column + "1" && fields.get(prefix + cell)?.text === value);
      if (!writable.length) invalid("该列没有可完整编辑的数据格");
      if (op.op === "format_dates") changes.push({target:prefix + op.column,format:op.format,example_year:op.example_year});
      else {
        for (const item of columnCalculations(op.column,op.calc,table,writable,prefix)) {
          if (columnChanges.has(item.target)) invalid("同一单元格存在多个列计算");
          columnChanges.set(item.target,item);
        }
      }
    } else {
      if (!input.structureTables?.includes(op.table)) invalid("缺少完整可预览的表格");
      if (input.cellContext) {
        const {row,column} = cellIndices(op.cell), count = op.count ?? 1;
        const insert = op.op === "insert_rows", at = row + (insert && op.side === "after" ? 1 : 0);
        if (column >= table.width || row >= height || at < input.cellContext.writable.top ||
            (!insert && at + count > height)) invalid("只能增删光标行之后的完整行");
        height += insert ? count : -count;
        if (height * table.width > tableCellLimit) invalid("新增后超过可预览的表格大小");
      }
      tables.push(op);
    }
  }
  const limit = input.cellContext ? Infinity : maxCompletionChanges;
  if (changes.length > limit) invalid("补全位置过多");
  // Explicit edits take priority, then expand column plans in the editor's forward target order.
  for (const edit of changes) columnChanges.delete(edit.target);
  for (const key of fields.keys()) {
    if (changes.length === limit) break;
    if (columnChanges.has(key)) {
      changes.push(columnChanges.get(key));
      columnChanges.delete(key);
    }
  }
  // A total that depends on edits beyond this preview would be calculated from stale cells.
  if (columnChanges.size) {
    const summary = changes.findIndex(edit => edit.target === "pAfter" && (!edit.calc ? /\d/.test(edit.new_text) :
      edit.calc.refs.some(ref => typeof ref === "string" && Array.from(referenceCells(ref)).some(key => columnChanges.has(key)))));
    if (summary >= 0) changes.splice(summary,1);
  }
  if (changes.some(edit => formulas.has(edit.target))) invalid("同一单元格同时指定了公式和文字");
  return {changes, ...(formulas.size && {formulas:[...formulas.values()]}), ...(tables.length && {tables}), partialColumns:columnChanges.size > 0};
}
