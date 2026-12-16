import { worksheetMessages } from "./table-completion-prompts.mjs";
import { arr, bool, compile, map, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { coordinate } from "../../shared/workbook-formulas.mjs";
import { WORKBOOK_LIMITS, workbookFillBounds } from "../../shared/workbook.mjs";
import { contextCellLimit, contextCharLimit, contextFieldLimit, isCompletionRange, referenceLimits, validReferenceRange, writableCellWindow } from "../../shared/table-completion-context.mjs";
import { checkCompletionBounds, clipCompletionFill, describeWritableRanges, inCompletionBounds } from "./completion-scope.mjs";
import { fault } from "../storage.mjs";
import { complete } from "./client.mjs";
import { modelConfig } from "./providers.mjs";
import { workbookCellStyle as style, workbookFillSeries } from "../workspace/spreadsheet.mjs";

const pattern = "^[A-Z]{1,3}[1-9]\\d{0,6}$";
const cell = str({pattern});
const addressRegex = new RegExp(pattern);
const validAddress = key => {
  if (typeof key !== "string" || !addressRegex.test(key)) return false;
  try { coordinate(key); return true; } catch { return false; }
};
const scalar = v => v === null || typeof v === "boolean" || Number.isFinite(v) ||
  typeof v === "string" && v.length <= contextFieldLimit;
const validStyle = compile(style);

export function checkedCellContext(raw, bounds) {
  if (!raw || !validAddress(raw.cursor) || !raw.cells || typeof raw.cells !== "object" || Array.isArray(raw.cells))
    fault("单元格补全上下文无效");
  const entries = Object.entries(raw.cells);
  if (entries.length > contextCellLimit || JSON.stringify(raw.cells).length > contextCharLimit+2)
    fault("单元格上下文超过补全预算");
  const writable = writableCellWindow(raw.cursor,bounds), cells = Object.create(null);
  if (raw.usedRange !== undefined) {
    const parts = typeof raw.usedRange === "string" ? raw.usedRange.split(":") : [];
    if (parts.length !== 2 || !parts.every(validAddress)) fault("表格已用范围无效");
    const [start,end] = parts.map(coordinate);
    if (start.row > end.row || start.column > end.column || end.row > writable.bottom || end.column > writable.right)
      fault("表格已用范围超出边界");
  }
  for (const [key, entry] of entries) {
    if (!validAddress(key) || !entry || !scalar(entry.value) ||
        entry.formula !== undefined && (typeof entry.formula !== "string" || !entry.formula.startsWith("=") || entry.formula.length > contextFieldLimit) ||
        entry.style !== undefined && !validStyle.check(entry.style) ||
        Object.keys(entry).some(k => !["value","formula","clipped","style"].includes(k)) ||
        entry.clipped !== undefined && entry.clipped !== true)
      fault("单元格快照的地址或内容无效");
    const {row,column} = coordinate(key);
    if (row <= writable.bottom && column <= writable.right) cells[key] = entry;
  }
  const currentCell = cells[raw.cursor] ?? {value:null,
    empty:typeof raw.cursorEmpty === "boolean" ? raw.cursorEmpty : !raw.truncated};
  return { cursor:raw.cursor, currentCell, cells, writable, ...(raw.usedRange && {usedRange:raw.usedRange}),
    truncated:raw.truncated === true, omittedCells:Number.isSafeInteger(raw.omittedCells) ? Math.max(0,raw.omittedCells) : 0 };
}

export async function workbookSuggestions(title, input, config, signal) {
  const raw = input.workbookContext;
  const context = checkedCellContext(raw);
  if (typeof raw.sheet !== "string" || !raw.sheet.trim() || raw.sheet.length > 128 ||
      typeof raw.sheetName !== "string" || raw.sheetName.length > 31 ||
      typeof input.doc !== "string" || !input.doc) fault("请指定当前文件和工作表");
  if (raw.selectedRanges !== undefined) {
    const {row,column} = coordinate(context.cursor);
    if (!Array.isArray(raw.selectedRanges) || !raw.selectedRanges.length || raw.selectedRanges.some(box =>
      !box || ![box.top,box.left,box.bottom,box.right].every(Number.isSafeInteger) ||
      box.top < 1 || box.left < 1 || box.bottom > context.writable.bottom || box.right > context.writable.right ||
      box.top > box.bottom || box.left > box.right) ||
      !raw.selectedRanges.some(box => box.top <= row && box.bottom >= row && box.left <= column && box.right >= column))
      fault("工作表选区与当前光标不一致");
    context.selectedRanges = raw.selectedRanges.map(({top,left,bottom,right}) => ({top,left,bottom,right}));
  }
  if (raw.mergedRanges !== undefined) {
    if (!Array.isArray(raw.mergedRanges) || raw.mergedRanges.length > referenceLimits.merges ||
        raw.mergedRanges.some(range => typeof range !== "string" || range.split(":").length !== 2 ||
          !range.split(":").every(validAddress))) fault("工作表合并范围无效");
    if (raw.mergedRanges.length) context.mergedRanges = raw.mergedRanges;
  }
  if (raw.referenceSheets !== undefined) {
    const references = arr(obj({
      name:str({minLength:1,maxLength:31}),
      headers:map(str({minLength:1,maxLength:referenceLimits.label})),
      filterRange:opt(str()),
      referencedRanges:opt(arr(str(),{maxItems:referenceLimits.ranges})),
    }),{maxItems:referenceLimits.sheets});
    if (!compile(references).check(raw.referenceSheets) ||
        raw.referenceSheets.some(s => !s.name.trim() || s.name.toLowerCase() === raw.sheetName.toLowerCase() ||
          Object.keys(s.headers).length > referenceLimits.headers || !Object.keys(s.headers).every(validAddress) ||
          s.filterRange !== undefined && !validReferenceRange(s.filterRange) ||
          s.referencedRanges && !s.referencedRanges.every(validReferenceRange)))
      fault("参考工作表结构无效");
    if (raw.referenceSheets.length) context.referenceSheets = raw.referenceSheets;
  }
  const result = {sheet:raw.sheet, cellEdits:[]};
  if (input.trigger !== "manual" && !Object.keys(context.cells).length) return result;
  describeWritableRanges(context);
  const sheet = str({enum:[raw.sheet]});
  // Describe style once per operation. Validate the mutually exclusive payloads below.
  const fields = {
    value:opt(union([str(),num(),bool()])),
    formula:opt(str({pattern:"^=",minLength:2,maxLength:8192})),
    style:opt(style),
  };
  const setCells = obj({op:oneOf(["set_cells"]),sheet,cells:arr(obj({cell,...fields}),{minItems:1})});
  const fill = obj({op:oneOf(["fill_range"]),sheet,range:str(),only_empty:opt(bool()),...fields,series:opt(workbookFillSeries)});
  const parameters = obj({id:str({enum:[input.doc]}),operations:arr(union([setCells,fill]))});
  const tools = [{type:"function",function:{name:"edit_online_table",
    description:"Preview a batch. Per cell or fill choose one of value, formula, or (only for fill_range) series. Optional style can also be used alone. Use only_empty:true to preserve populated cells. Fills run before set_cells exceptions. Empty operations means no suggestion.",parameters}}];
  const messages = worksheetMessages(title,input,context);
  const calls = await complete(config ?? modelConfig("completion",input.modelId), messages, 8192, signal, {tools});
  let args;
  try { args = JSON.parse(calls[0].function.arguments); } catch { fault("工作表补全参数不是完整的 JSON",502); }
  const validPayload = edit => {
    const count = ["value","formula","series"].filter(key => Object.hasOwn(edit,key)).length;
    return count === 1 || count === 0 && edit.style !== undefined;
  };
  if (!compile(parameters).check(args) || !args.operations.every(op =>
      op.op === "fill_range" ? validPayload(op) : op.cells.every(validPayload))) fault("补全工具的文件、工作表或参数与快照不符",502);
  const seen = new Set();
  const hasFill = args.operations.some(operation => operation.op === "fill_range");
  let remaining = WORKBOOK_LIMITS.batchCells, outside, fillsCursor = false;
  const cursor = coordinate(context.cursor);
  for (const operation of args.operations) {
    if (operation.op === "fill_range") {
      const {op,sheet,...fill} = operation;
      let box;
      try { box = workbookFillBounds(fill,remaining); } catch (error) { fault(error.message,502); }
      remaining -= box.count;
      const fits = isCompletionRange(context,box);
      if (!fits) outside ??= fill.range;
      const parts = fits ? [fill] : clipCompletionFill(context,fill,box);
      for (const part of parts) (result.fills ??= []).push(part);
      if (cursor.row >= box.top && cursor.row <= box.bottom && cursor.column >= box.left && cursor.column <= box.right &&
          !context.currentCell.clipped && (!fill.only_empty || context.currentCell.empty)) fillsCursor = true;
      continue;
    }
    remaining -= operation.cells.length;
    if (remaining < 0) fault("补全超过工作簿单批 20 万个单元格的容量",502);
    for (const {cell:address,...edit} of operation.cells) {
      if (!validAddress(address)) fault("工作表补全地址无效",502);
      if (!inCompletionBounds(context,address)) {
        outside ??= address;
        continue;
      }
      if (seen.has(address) || context.cells[address]?.clipped)
        fault("工作表补全超出可预览范围或重复修改同一格",502);
      seen.add(address);
      const previous = context.cells[address];
      if (hasFill || edit.formula && edit.formula !== previous?.formula ||
          Object.hasOwn(edit,"value") && (!!previous?.formula || previous?.value !== edit.value) ||
          Object.entries(edit.style ?? {}).some(([key,v]) => previous?.style?.[key] !== v))
        result.cellEdits.push({address,...edit});
    }
  }
  try {
    checkCompletionBounds(context,outside,fillsCursor || result.cellEdits.some(edit => edit.address === context.cursor));
  } catch (error) { fault(error.message,502); }
  return result;
}
