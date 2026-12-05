import { coordinate, MAX_COLS, MAX_ROWS, workbookValues } from "./workbook-formulas.mjs";
import { WORKBOOK_LIMITS, workbookRange, workbookFillBounds, workbookRangeUpdates } from "./workbook.mjs";
import { cellAddress } from "./table-cells.mjs";

const addressPattern = /^[A-Z]{1,3}[1-9]\d{0,6}$/;
export const contextCellLimit = 512;
export const contextCharLimit = 24000;
export const contextFieldLimit = 1000;
const completionStyleKeys = ["bold","italic","underline","strike","align","color","background","format","numberFormat","fontFamily","fontSize","vertical","wrap","indent","border"];

const hasValue = value => typeof value === "string" ? !!value.trim() :
  typeof value === "boolean" || Number.isFinite(value);

export function writableCellWindow(cursor, {height = MAX_ROWS, width = MAX_COLS} = {}) {
  return {top:coordinate(cursor).row, bottom:Math.min(MAX_ROWS,height), left:1, right:Math.min(MAX_COLS,width)};
}
export function isCompletionRange(context, box) {
  const contains = area => box.top >= area.top && box.bottom <= area.bottom && box.left >= area.left && box.right <= area.right;
  return contains(context.writable) && (box.top > context.writable.top || box.left >= coordinate(context.cursor).column) &&
    (!context.selectedRanges || context.selectedRanges.some(contains));
}
export function isCompletionCell(context, address, sourceCells) {
  if (!addressPattern.test(address)) return false;
  let pos;
  try { pos = coordinate(address); } catch { return false; }
  const known = context.cells[address], source = sourceCells?.[address];
  if (known?.clipped || !known && source && (source.formula || source.value != null && source.value !== "")) return false;
  return isCompletionRange(context,{top:pos.row,bottom:pos.row,left:pos.column,right:pos.column});
}

export function sparseCellContext(cells, cursor, evaluate) {
  const focus = coordinate(cursor);
  const entries = [];
  let total = 0, top = Infinity, left = Infinity, bottom = 0, right = 0;
  const priority = (a,b) => a.group - b.group || Math.abs(a.row-focus.row) - Math.abs(b.row-focus.row) ||
    Math.abs(a.column-focus.column) - Math.abs(b.column-focus.column) || a.row-b.row || a.column-b.column;
  for (const address in cells) {
    if (!addressPattern.test(address)) continue;
    const cell = cells[address];
    const item = cell !== null && typeof cell === "object" ? cell : {value:cell};
    if (!hasValue(item.value) && !item.formula) continue;
    const {row, column} = coordinate(address);
    total++;
    top = Math.min(top,row); bottom = Math.max(bottom,row);
    left = Math.min(left,column); right = Math.max(right,column);
    const nearColumn = Math.abs(focus.column - column) < 8;
    let group = 4;
    if (row === focus.row && column === focus.column) group = 0;
    else if (row === 1 && nearColumn) group = 1;
    else if (nearColumn && Math.abs(row - focus.row) <= 2) group = 2;
    else if (row === 1) group = 3;
    entries.push({ address, item, row, column, group });
    if (entries.length === contextCellLimit * 2) {
      entries.sort(priority);
      entries.length = contextCellLimit;
    }
  }
  entries.sort(priority);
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
  return { cursor, cursorEmpty:!hasValue(cells[cursor]?.value ?? cells[cursor]) && !cells[cursor]?.formula,
    cells:result, ...(total && {usedRange:cellAddress(top,left) + ":" + cellAddress(bottom,right)}),
    writable:writableCellWindow(cursor), truncated:clipped || included < total, omittedCells:total - included };
}

export function workbookCompletionContext(book, sheetId, cursor, ranges = [], value = workbookValues(book)) {
  const sheet = book.sheets.find(tab => tab.id === sheetId);
  if (!sheet) throw Error("工作表不存在");
  const context = sparseCellContext(sheet.cells, cursor, address => value(sheet.id,address));
  return { sheet:sheet.id, sheetName:sheet.name, ...context,
    ...(ranges.length && !(ranges.length === 1 && ranges[0] === cursor) && {selectedRanges:ranges.map(workbookRange)}),
    ...(book.date1904 && {date1904:true}) };
}

export async function workbookCompletionEdits(context, sourceCells, reply, signal) {
  if (reply.sheet !== context.sheet || !sourceCells) return [];
  const edits = [];
  let remaining = WORKBOOK_LIMITS.batchCells;
  const include = edit => {
    if (isCompletionCell(context,edit.address,sourceCells)) edits.push(edit);
  };
  for (const fill of reply.fills ?? []) {
    if (!isCompletionRange(context,workbookFillBounds(fill,remaining))) throw Error("填充范围超出本次可编辑的单元格");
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
