import { coordinate, MAX_COLS, MAX_ROWS, workbookValues } from "./workbook-formulas.mjs";
import { maxCompletionChanges } from "./completion-targets.mjs";
import { cellAddress } from "./table-cells.mjs";

const addressPattern = /^[A-Z]{1,3}[1-9]\d{0,6}$/;
export const contextCellLimit = 512;
export const contextCharLimit = 24000;
const fieldLimit = 1000;
export const completionStyleKeys = ["bold","italic","underline","strike","align","color","background","format","numberFormat"];

const hasValue = value => typeof value === "string" ? !!value.trim() :
  typeof value === "boolean" || Number.isFinite(value);

export function writableCellWindow(cursor) {
  const { row, column } = coordinate(cursor);
  return {top:row, bottom:Math.min(MAX_ROWS, row + maxCompletionChanges - 1),
    left:Math.max(1, column - 4), right:Math.min(MAX_COLS, column + 4)};
}
export function isCompletionCell(context, address) {
  if (!addressPattern.test(address)) return false;
  let pos;
  try { pos = coordinate(address); } catch { return false; }
  const {top,bottom,left,right} = context.writable, {column} = coordinate(context.cursor);
  return pos.row >= top && pos.row <= bottom && pos.column >= left && pos.column <= right &&
    (pos.row > top || pos.column >= column) && !context.blocked?.includes(address) &&
    !context.cells[address]?.clipped;
}

export function sparseCellContext(cells, cursor, evaluate) {
  const focus = coordinate(cursor);
  const entries = [];
  for (const [address, cell] of Object.entries(cells)) {
    if (!addressPattern.test(address)) continue;
    const item = cell !== null && typeof cell === "object" ? cell : {value:cell};
    if (!hasValue(item.value) && !item.formula) continue;
    const {row, column} = coordinate(address);
    const right = column > focus.column;
    if (right && (column > focus.column + 4 || row !== 1 && Math.abs(row-focus.row) > 2)) continue;
    entries.push({ address, item, row, column, group: right ? 3 : row === 1 ? 0 : row === focus.row ? 1 : 2 });
  }
  entries.sort((a,b) => a.group - b.group || Math.abs(a.row-focus.row) - Math.abs(b.row-focus.row) ||
    Math.abs(a.column-focus.column) - Math.abs(b.column-focus.column) || a.row-b.row || a.column-b.column);
  const result = Object.create(null);
  let chars = 0, included = 0, clipped = false;
  for (const {address, item} of entries) {
    if (included === contextCellLimit || chars >= contextCharLimit) break;
    const value = item.formula && evaluate ? evaluate(address) : item.value;
    const entry = { value: typeof value === "string" ? value.slice(0,fieldLimit) : value ?? null };
    if (item.formula) entry.formula = item.formula.slice(0,fieldLimit);
    if (item.style) {
      const style = Object.fromEntries(completionStyleKeys.filter(key => item.style[key] != null)
        .map(key => [key, typeof item.style[key] === "string" ? item.style[key].slice(0,255) : item.style[key]]));
      if (Object.keys(style).length) entry.style = style;
    }
    if (typeof value === "string" && value.length > fieldLimit || item.formula?.length > fieldLimit) {
      entry.clipped = true;
      clipped = true;
    }
    const cost = address.length + JSON.stringify(entry).length + 4;
    if (chars + cost > contextCharLimit) break;
    result[address] = entry;
    chars += cost;
    included++;
  }
  return { cursor, cells:result, writable:writableCellWindow(cursor),
    truncated:clipped || included < entries.length, omittedCells:entries.length - included };
}

export function workbookCompletionContext(book, sheetId, cursor) {
  const sheet = book.sheets.find(tab => tab.id === sheetId);
  if (!sheet) throw Error("工作表不存在");
  const value = workbookValues(book);
  const context = sparseCellContext(sheet.cells, cursor, address => value(sheet.id,address));
  const blocked = [];
  for (let r = context.writable.top; r <= context.writable.bottom; r++) {
    for (let c = context.writable.left; c <= context.writable.right; c++) {
      const address = cellAddress(r,c), cell = sheet.cells[address];
      if (cell && (cell.formula || hasValue(cell.value)) && !Object.hasOwn(context.cells,address))
        blocked.push(address);
    }
  }
  return { sheet:sheet.id, sheetName:sheet.name, ...context, ...(book.date1904 && {date1904:true}),
    ...(blocked.length && {blocked}) };
}
