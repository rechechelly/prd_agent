import { coordinate, MAX_COLS, MAX_ROWS, workbookValues } from "./workbook-formulas.mjs";
import { WORKBOOK_LIMITS, workbookRangeUpdates } from "./workbook.mjs";

const addressPattern = /^[A-Z]{1,3}[1-9]\d{0,6}$/;
export const contextCellLimit = 512;
export const contextCharLimit = 24000;
export const contextFieldLimit = 1000;
const completionStyleKeys = ["bold","italic","underline","strike","align","color","background","format","numberFormat","fontFamily","fontSize","vertical","wrap","indent","border"];

const hasValue = value => typeof value === "string" ? !!value.trim() :
  typeof value === "boolean" || Number.isFinite(value);

export function writableCellWindow(cursor, {height = MAX_ROWS, width = MAX_COLS} = {}) {
  const { row, column } = coordinate(cursor);
  return {top:row, bottom:Math.min(MAX_ROWS,height), left:1, right:Math.min(column,width)};
}
export function isCompletionCell(context, address, sourceCells) {
  if (!addressPattern.test(address)) return false;
  let pos;
  try { pos = coordinate(address); } catch { return false; }
  const {top,bottom,left,right} = context.writable, {column} = coordinate(context.cursor);
  const known = context.cells[address], source = sourceCells?.[address];
  if (known?.clipped || !known && source && (source.formula || source.value != null && source.value !== "")) return false;
  return pos.row >= top && pos.row <= bottom && pos.column >= left && pos.column <= right &&
    (pos.row > top || pos.column >= column);
}

export function sparseCellContext(cells, cursor, evaluate) {
  const focus = coordinate(cursor);
  const entries = [];
  for (const [address, cell] of Object.entries(cells)) {
    if (!addressPattern.test(address)) continue;
    const item = cell !== null && typeof cell === "object" ? cell : {value:cell};
    if (!hasValue(item.value) && !item.formula) continue;
    const {row, column} = coordinate(address);
    if (column > focus.column) continue;
    const nearColumn = focus.column - column < 8;
    let group = 3;
    if (row === focus.row && column === focus.column) group = 0;
    else if (row === 1 && nearColumn) group = 1;
    else if (nearColumn && Math.abs(row - focus.row) <= 2) group = 2;
    entries.push({ address, item, row, column, group });
  }
  entries.sort((a,b) => a.group - b.group || Math.abs(a.row-focus.row) - Math.abs(b.row-focus.row) ||
    Math.abs(a.column-focus.column) - Math.abs(b.column-focus.column) || a.row-b.row || a.column-b.column);
  const result = Object.create(null);
  let chars = 0, included = 0, clipped = false;
  for (const {address, item} of entries) {
    if (included === contextCellLimit || chars >= contextCharLimit) break;
    const value = item.formula && evaluate ? evaluate(address) : item.value;
    const entry = { value: typeof value === "string" ? value.slice(0,contextFieldLimit) : value ?? null };
    if (item.formula) entry.formula = item.formula.slice(0,contextFieldLimit);
    if (item.style) {
      const style = Object.fromEntries(completionStyleKeys.filter(key => item.style[key] != null)
        .map(key => [key, typeof item.style[key] === "string" ? item.style[key].slice(0,255) : item.style[key]]));
      if (Object.keys(style).length) entry.style = style;
    }
    if (typeof value === "string" && value.length > contextFieldLimit || item.formula?.length > contextFieldLimit) {
      entry.clipped = true;
      clipped = true;
    }
    const cost = address.length + JSON.stringify(entry).length + 4;
    if (chars + cost > contextCharLimit) break;
    result[address] = entry;
    chars += cost;
    included++;
  }
  return { cursor, cursorEmpty:!Object.hasOwn(result,cursor), cells:result, writable:writableCellWindow(cursor),
    truncated:clipped || included < entries.length, omittedCells:entries.length - included };
}

export function workbookCompletionContext(book, sheetId, cursor) {
  const sheet = book.sheets.find(tab => tab.id === sheetId);
  if (!sheet) throw Error("工作表不存在");
  const value = workbookValues(book);
  const context = sparseCellContext(sheet.cells, cursor, address => value(sheet.id,address));
  return { sheet:sheet.id, sheetName:sheet.name, ...context, ...(book.date1904 && {date1904:true}) };
}

export async function workbookCompletionEdits(context, sourceCells, reply, signal) {
  if (reply.sheet !== context.sheet || !sourceCells) return [];
  const edits = [];
  let remaining = WORKBOOK_LIMITS.batchCells;
  const include = edit => {
    if (isCompletionCell(context,edit.address,sourceCells)) edits.push(edit);
  };
  for (const fill of reply.fills ?? []) {
    for (const edit of workbookRangeUpdates(fill,remaining)) {
      const cell = sourceCells[edit.address];
      if (!fill.only_empty || !cell?.formula && (cell?.value == null || cell.value === "")) include(edit);
      if (--remaining % 2000 === 0) {
        await new Promise(resolve => setTimeout(resolve,0));
        signal?.throwIfAborted();
      }
    }
  }
  if (reply.cellEdits.length > remaining) throw Error("补全超过工作簿 20 万个单元格的容量");
  for (const edit of reply.cellEdits) include(edit);
  return edits;
}
