import { cellAddress, cellIndices, completionTableLimit, referenceTableCellLimit, referenceTableTextLimit, tableCellLimit } from "../../shared/table-cells.mjs";
import { isCompletionCell, sparseCellContext, writableCellWindow } from "../../shared/table-completion-context.mjs";
import { fault } from "../storage.mjs";
import { checkedCellContext } from "./cell-completion.mjs";

const tableId = /^T[1-9]\d{0,5}$/;
const address = /^[A-Z]{1,3}[1-9]\d{0,6}$/;
const dimensionsValid = t => Number.isSafeInteger(t.width) && t.width > 0 &&
  Number.isSafeInteger(t.height) && t.height > 0;
function inside(table,key) {
  if (!address.test(key)) return false;
  const {row,column} = cellIndices(key);
  return row < table.height && column < table.width;
}

// Construct the in-cell request from an allowlist so a stale editor cannot attach adjacent blocks.
export function activeTableSnapshot(input) {
  const sources = Array.isArray(input.tables) ? input.tables : [input.table];
  const declared = sources.find(source => source?.target);
  if (input.cellContext == null && (!input.documentLayout || input.codeLanguage !== undefined || !declared)) return;
  const id = input.cellContext?.table ?? declared?.id ?? "T1";
  const table = sources.find(t => t && (t.id ?? "T1") === id);
  if (!tableId.test(id) || !table || !dimensionsValid(table)) fault("无法定位光标所在的表格");
  if (table.target && (!Number.isSafeInteger(table.target.row) || table.target.row < 1 || table.target.row > table.height ||
      !Number.isSafeInteger(table.target.column) || table.target.column < 1 || table.target.column > table.width))
    fault("表格光标超出范围");
  const cursor = table.target && cellAddress(table.target.row,table.target.column);
  const focus = input.cellContext ? checkedCellContext(input.cellContext,table) : sparseCellContext(table.cells || {},cursor);
  if (!inside(table,focus.cursor) || (cursor && cursor !== focus.cursor)) fault("表格光标与快照不一致");
  focus.table = id;
  if (!input.cellContext) focus.writable = writableCellWindow(focus.cursor,table);
  const selection = input.cellContext?.selection;
  if (selection) {
    const {top,left,bottom,right} = selection, {row,column} = cellIndices(focus.cursor);
    if (![top,left,bottom,right].every(Number.isSafeInteger) || top !== row + 1 || right !== column + 1 ||
        left < 1 || left > right || bottom < top || bottom > table.height) fault("表格选区与光标不一致");
    focus.selection = focus.writable = {top,left,bottom,right};
  }
  function writable(key) {
    if (!selection) return isCompletionCell(focus,key);
    const {row,column} = cellIndices(key);
    return row >= selection.top-1 && row < selection.bottom && column >= selection.left-1 && column < selection.right && !focus.cells[key]?.clipped;
  }
  const cells = Object.create(null);
  for (const [key,entry] of Object.entries(focus.cells)) {
    if (!inside(table,key)) fault("引用的单元格超出当前表格");
    if (!entry.clipped && entry.value != null) cells[key] = String(entry.value);
  }
  const aliases = new Map(), targets = [];
  for (const field of Array.isArray(input.targets) ? input.targets : []) {
    if (typeof field?.key !== "string" || typeof field.text !== "string") continue;
    const key = field.key.startsWith(id + ".") ? field.key.slice(id.length + 1) : field.key;
    if (!inside(table,key) || aliases.has(key) || !writable(key)) continue;
    // An omitted populated cell must never be mistaken for an empty edit target.
    if (field.text !== (cells[key] ?? "") || table.cells?.[key] !== undefined && table.cells[key] !== field.text) continue;
    aliases.set(key,field.key);
    cells[key] = field.text;
    targets.push({key,text:field.text,append:field.append === true});
  }
  const observed = {...cells};
  const complete = input.cellContext?.truncated === false && !focus.omittedCells &&
    !Object.values(focus.cells).some(entry => entry.clipped);
  const visible = {width:focus.writable.right,height:focus.writable.bottom};
  const inputValue = key => Object.hasOwn(observed,key) ? observed[key] :
    complete && inside(visible,key) ? "" : undefined;
  function resolveCell(key) {
    if (!input.cellContext || key === focus.cursor || !inside(table,key) || !writable(key)) return;
    const text = cells[key] ?? "";
    if (table.cells?.[key] !== undefined && table.cells[key] !== text) return;
    aliases.set(key,Array.isArray(input.tables) ? id + "." + key : key);
    return {key,text,append:true};
  }
  return { aliases, resolveCell, snapshot:{ doc:input.doc, trigger:input.trigger, documentLayout:true, cellContext:focus,
    structureTables:!selection && complete && visible.width === table.width && table.width * table.height <= tableCellLimit && Array.isArray(input.structureTables) &&
      input.structureTables.includes(id) ? [id] : [], table:{id,width:table.width,height:table.height,cells,inputValue}, targets } };
}

export function referenceTableSnapshots(input, writable) {
  if (!Array.isArray(input.referenceTables) || input.codeLanguage !== undefined) return [];
  const ids = new Set(writable.map(t => t.id));
  let left = referenceTableCellLimit, chars = referenceTableTextLimit;
  return input.referenceTables.slice(0,completionTableLimit).map(table => {
    if (!table || !tableId.test(table.id) || ids.has(table.id) || !dimensionsValid(table) ||
        !table.cells || typeof table.cells !== "object" || Array.isArray(table.cells))
      fault("只读参考表的编号、尺寸或内容无效");
    ids.add(table.id);
    const cells = Object.create(null);
    let truncated = table.truncated === true;
    for (const [key,text] of Object.entries(table.cells)) {
      if (!inside(table,key) || typeof text !== "string" || !text.trim()) continue;
      if (!left || !chars) { truncated = true; break; }
      const value = text.slice(0,Math.min(1000,chars));
      if (value.length < text.length) { truncated = true; continue; }
      cells[key] = value;
      left--;
      chars -= value.length;
    }
    return { id:table.id,width:table.width,height:table.height,cells,...(truncated && {truncated}) };
  });
}
