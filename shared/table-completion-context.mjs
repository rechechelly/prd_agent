import { coordinate, MAX_COLS, MAX_ROWS, workbookValues } from "./workbook-formulas.mjs";
import { WORKBOOK_LIMITS, workbookRange, workbookFillBounds, workbookRangeUpdates } from "./workbook.mjs";
import { cellAddress } from "./table-cells.mjs";
import { normalizeFormulaSeparators } from "./excel-formula-syntax.mjs";
import { tokenize } from "../node_modules/xlcalc/dist/syntax/tokens.js";

const addressPattern = /^[A-Z]{1,3}[1-9]\d{0,6}$/;
export const contextCellLimit = 512;
export const contextCharLimit = 24000;
const fimCellChars = 7600;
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
  if (known?.clipped || !known && (source?.formula || hasValue(source?.value))) return false;
  return isCompletionRange(context,{top:pos.row,bottom:pos.row,left:pos.column,right:pos.column});
}

export function sparseCellContext(cells, cursor, evaluate) {
  const focus = coordinate(cursor);
  const entries = [];
  let cutoff;
  let total = 0, top = Infinity, left = Infinity, bottom = 0, right = 0;
  const priority = (a,b) => a.group - b.group || Math.abs(a.row-focus.row) - Math.abs(b.row-focus.row) ||
    Math.abs(a.column-focus.column) - Math.abs(b.column-focus.column) || a.row-b.row || a.column-b.column;
  for (const address in cells) {
    if (!addressPattern.test(address)) continue;
    const cell = cells[address];
    const item = cell !== null && typeof cell === "object" ? cell : {value:cell};
    if (!hasValue(item.value) && !item.formula) continue;
    // addressPattern already guarantees uppercase column letters followed by a row number.
    // Avoid re-normalizing and matching every key in a large sheet.
    let split = 0, column = 0;
    while (address.charCodeAt(split) >= 65) column = column * 26 + address.charCodeAt(split++) - 64;
    const row = Number(address.slice(split));
    if (row > MAX_ROWS || column > MAX_COLS) coordinate(address);
    total++;
    top = Math.min(top,row); bottom = Math.max(bottom,row);
    left = Math.min(left,column); right = Math.max(right,column);
    const nearColumn = Math.abs(focus.column - column) < 8;
    let group = 4;
    if (row === focus.row && column === focus.column) group = 0;
    else if (row === 1 && nearColumn) group = 1;
    else if (nearColumn && Math.abs(row - focus.row) <= 2) group = 2;
    else if (row === 1) group = 3;
    const entry = { address, item, row, column, group };
    // The last retained candidate already outranks anything below this cutoff.
    if (cutoff && priority(entry,cutoff) > 0) continue;
    entries.push(entry);
    if (entries.length === contextCellLimit * 2) {
      entries.sort(priority);
      entries.length = contextCellLimit;
      cutoff = entries[contextCellLimit-1];
    }
  }
  entries.sort(priority);
  const result = Object.create(null);
  let chars = 0, sent = 0, included = 0, clipped = false;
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
    // Apply the FIM budget to the snapshot itself. Unknown populated cells
    // must stay protected when validating a proposed range against the source.
    const size = JSON.stringify([address,entry.formula ?? entry.value]).length;
    if (sent + size > fimCellChars) continue;
    sent += size;
    result[address] = entry;
    chars += cost;
    included++;
  }
  return { cursor, cursorEmpty:!hasValue(cells[cursor]?.value ?? cells[cursor]) && !cells[cursor]?.formula,
    cells:result, ...(total && {usedRange:cellAddress(top,left) + ":" + cellAddress(bottom,right)}),
    writable:writableCellWindow(cursor), truncated:clipped || included < total, omittedCells:total - included };
}

export const referenceLimits = { sheets:3, headers:16, label:48, ranges:6, merges:24 };

export function validReferenceRange(range) {
  if (typeof range !== "string" || range.length > 25) return false;
  try {
    const [token,end] = tokenize(range);
    return token.t === "ref" && token.ref.text === range.toUpperCase() && end.t === "eof";
  } catch { return false; }
}

// Probe a fixed number of addresses. A title or blank line may precede the header.
// Never enumerate a source sheet, invoke its evaluator or forward a sample of its records.
function sheetHeaders(sheet) {
  const box = sheet.filterRange && workbookRange(sheet.filterRange);
  const first = sheet.filterHeaderRow ?? 1, left = box?.left ?? 1;
  const last = Math.min(box?.right ?? MAX_COLS, left + referenceLimits.headers - 1);
  for (let row = first; row <= (sheet.filterHeaderRow ?? 6); row++) {
    const headers = {};
    for (let col = left; col <= last; col++) {
      const address = cellAddress(row,col), cell = sheet.cells[address];
      const value = cell?.value;
      if (cell?.formula || typeof value !== "string" || value.length > referenceLimits.label ||
          !/\p{L}/u.test(value) || /[@\r\n]|:\/\//.test(value)) continue;
      headers[address] = value.trim();
    }
    if (sheet.filterHeaderRow || new Set(Object.values(headers)).size >= 2) return headers;
  }
  return {};
}

function nearbySheetReferences(context) {
  const focus = coordinate(context.cursor), refs = new Map();
  let checked = 0;
  for (const [address,{formula,clipped}] of Object.entries(context.cells)) {
    if (clipped || !formula?.includes("!")) continue;
    const {row,column} = coordinate(address);
    if (Math.abs(row-focus.row) > 2 || Math.abs(column-focus.column) > 7) continue;
    if (++checked > 16) break;
    // Tokenization also handles unfinished function calls, quoted names and string literals.
    const text = normalizeFormulaSeparators(formula.slice(1).trimEnd());
    // A trailing "!" identifies a sheet before a range is typed. Never send the synthetic address.
    const incomplete = text.endsWith("!");
    let tokens;
    try { tokens = tokenize(incomplete ? text+"A1" : text); } catch { continue; }
    for (const token of tokens) {
      if (token.t !== "ref" || !token.sheet || token.last) continue;
      const key = token.sheet.toLowerCase();
      if (!refs.has(key)) refs.set(key,new Set());
      const ranges = refs.get(key);
      if (ranges.size < referenceLimits.ranges && !(incomplete && token === tokens.at(-2)))
        ranges.add(token.ref.text);
    }
  }
  return refs;
}

function referenceSheets(book, active, context) {
  if (book.sheets.length < 2) return [];
  const refs = nearbySheetReferences(context);
  const current = context.cells[context.cursor];
  const infer = !refs.size && book.sheets.length <= 12 &&
    (!current && /汇总|统计|summary|overview/i.test(active.name) ||
      /^=(?:SUMIFS?|COUNTIFS?|AVERAGEIFS?|[VXH]?LOOKUP|MATCH)\s*\([^)!]*$/i.test(current?.formula));
  if (!refs.size && !infer) return [];

  const labels = sheetHeaders(active);
  const key = value => value.toLowerCase();
  const names = new Set(Object.values(labels).map(key));
  const {column} = coordinate(context.cursor);
  const target = Object.entries(labels).find(([address]) => coordinate(address).column === column)?.[1];
  if (infer && !target) return [];
  const sources = new Map(book.sheets.filter(sheet => sheet !== active).map(sheet => [key(sheet.name),sheet]));
  const ordered = infer ? sources.values() : [...refs.keys()].map(name => sources.get(name)).filter(Boolean).slice(0,referenceLimits.sheets);
  const result = [];
  for (const sheet of ordered) {
    const ranges = refs.get(key(sheet.name));
    const headers = sheetHeaders(sheet);
    const common = Object.entries(headers).filter(([,value]) => names.has(key(value)));
    // With no explicit reference require a unique match for the output and at least one key.
    if (infer && (!common.some(([,value]) => key(value) === key(target)) ||
        new Set(common.map(([,value]) => key(value))).size < 2)) continue;
    result.push({name:sheet.name,
      headers:ranges && sheet.filterHeaderRow ? headers : Object.fromEntries(common),
      ...(ranges?.size && {referencedRanges:[...ranges]}),
      ...(sheet.filterRange && {filterRange:sheet.filterRange})});
  }
  return infer && result.length !== 1 ? [] : result;
}

function nearbyMerges(sheet, context) {
  if (!sheet.merges?.length) return [];
  const {row,column} = coordinate(context.cursor);
  const areas = context.selectedRanges?.slice(0,referenceLimits.merges) ??
    [{top:row-2,bottom:row+2,left:column-7,right:column+7}];
  const ranges = [];
  for (const range of sheet.merges) {
    const {top,bottom,left,right} = workbookRange(range);
    if (top <= row && bottom >= row && left <= column && right >= column) ranges.unshift(range);
    else if (ranges.length < referenceLimits.merges && areas.some(area =>
      top <= area.bottom && bottom >= area.top && left <= area.right && right >= area.left)) ranges.push(range);
  }
  return ranges.slice(0,referenceLimits.merges);
}

export function workbookCompletionContext(book, sheetId, cursor, ranges = [], value = workbookValues(book)) {
  const sheet = book.sheets.find(tab => tab.id === sheetId);
  if (!sheet) throw Error("工作表不存在");
  const context = sparseCellContext(sheet.cells, cursor, address => value(sheet.id,address));
  if (ranges.length && !(ranges.length === 1 && ranges[0] === cursor)) context.selectedRanges = ranges.map(workbookRange);
  const mergedRanges = nearbyMerges(sheet,context);
  const references = referenceSheets(book,sheet,context);
  return { sheet:sheet.id, sheetName:sheet.name, ...context,
    ...(references.length && {referenceSheets:references}),
    ...(mergedRanges.length && {mergedRanges}),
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
      if (!fill.only_empty || !cell?.formula && !hasValue(cell?.value)) include(edit);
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
