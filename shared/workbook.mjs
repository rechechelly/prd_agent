import { cellAddress, forEachTableOperation } from "./table-cells.mjs";
import { filterHeaderRow, validFilter } from "./workbook-filters.mjs";
import { workbookSeries } from "./workbook-series.mjs";
import { WORKBOOK_LIMITS } from "./workbook-limits.mjs";
import { workspaceSaveBytes } from "./workspace-files.mjs";
import {
  coordinate,
  MAX_ROWS,
  MAX_COLS,
  moveInterval,
  restructureFormula,
  translateFormula,
} from "./workbook-formulas.mjs";
import { changeWorkbookMerge, coveredCellAnchor, mergeSummary, workbookRange } from "./workbook-ranges.mjs";
export { workbookRange } from "./workbook-ranges.mjs";
export { workbookValues, translateFormula } from "./workbook-formulas.mjs";

export { WORKBOOK_LIMITS };
export const workbookCellLimitMessage = `每个工作簿最多支持 ${WORKBOOK_LIMITS.cells.toLocaleString("zh-CN")} 个已用单元格`;
export const createWorkbook = () => ({ sheets: [{ id: "sheet-1", name: "Sheet1", cells: {} }] });
export const cellText = (cell) => String(cell?.formula ?? cell?.value ?? "");
export function cellFromText(input) {
  const text = String(input ?? "");
  if (!text) return {};
  if (text.startsWith("=")) return { formula: text };
  if (text.startsWith("'")) return { value: text.slice(1) };
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text) && Number.isFinite(Number(text)))
    return { value: Number(text) };
  if (/^(true|false)$/i.test(text)) return { value: text.toLowerCase() === "true" };
  return { value: text };
}

const plain = (x) => !!x && typeof x === "object" && !Array.isArray(x);
function checkName(name) {
  if (typeof name !== "string" || !name.trim() || name.length > 31 || /[\[\]:*?/\\\u0000-\u001f]/.test(name))
    throw Error("工作表名称需为 1–31 个字符，不能包含方括号、冒号、斜杠、星号或问号");
  if (name === "History" || name.startsWith("'") || name.endsWith("'"))
    throw Error("此名称不能用作 Excel 工作表名称");
}
export function workbookSheet(book, selector) {
  if (typeof selector !== "string") throw Error("请提供工作表 ID 或名称");
  const sheet =
    book.sheets.find((s) => s.id === selector) ??
    book.sheets.find((s) => s.name.toLowerCase() === selector.toLowerCase());
  if (!sheet) throw Error("工作表不存在：" + selector + "。用 read_online_file({id}) 查看当前 sheets，再按返回的工作表 ID 或名称读取。");
  return sheet;
}
function checkCell(cell) {
  if (
    !plain(cell) ||
    (cell.value != null && !["string", "number", "boolean"].includes(typeof cell.value)) ||
    (typeof cell.value === "number" && !Number.isFinite(cell.value))
  )
    throw Error("单元格值需要文本、有限数字或布尔值");
  if (
    Object.hasOwn(cell, "formula") &&
    (typeof cell.formula !== "string" ||
      !cell.formula.startsWith("=") ||
      cell.formula.length > 8192 ||
      cell.value != null)
  )
    throw Error("公式请单独存储，以 = 开头，最多 8192 字符");
  if (cell.style != null && !plain(cell.style)) throw Error("单元格样式需为对象");
  for (const [key, val] of Object.entries(cell.style ?? {})) {
    if (val == null) continue;
    if (key === "fontSize" && (!Number.isFinite(val) || val < 1 || val > 409) ||
        key === "border" && (!Number.isInteger(val) || val < 0 || val > 15) ||
        key === "indent" && (!Number.isInteger(val) || val < 0 || val > 250)) throw Error("无效的单元格格式");
    if (["bold", "italic", "underline", "strike","wrap"].includes(key) && typeof val !== "boolean")
      throw Error("字体样式开关应为布尔值");
    if (["color", "background", "align", "format", "numberFormat","vertical","fontFamily"].includes(key) && typeof val !== "string")
      throw Error("颜色、对齐和数值格式应为文本");
  }
}
export function validateWorkbook(book) {
  if (!Array.isArray(book?.sheets) || !book.sheets.length || book.sheets.length > WORKBOOK_LIMITS.sheets)
    throw Error("工作簿需要 1–100 张工作表");
  const selectors = new Set();
  let cells = 0,
    mergedCells = 0;
  if (book.excelStyles !== undefined && (!Array.isArray(book.excelStyles) || !book.excelStyles.every(plain)))
    throw Error("工作簿样式表格式无效");
  for (const sheet of book.sheets) {
    checkName(sheet?.name);
    if (typeof sheet.id !== "string" || !sheet.id.trim() || sheet.id.length > 128)
      throw Error("工作表 ID 无效");
    for (const key of new Set([sheet.id.toLowerCase(), sheet.name.toLowerCase()])) {
      if (selectors.has(key)) throw Error("工作表 ID 或名称与另一张工作表重复");
      selectors.add(key);
    }
    if (!plain(sheet.cells)) throw Error("工作表缺少单元格");
    for (const [field, limit] of [["hiddenRows", MAX_ROWS], ["hiddenColumns", MAX_COLS]]) {
      const indexes = sheet[field];
      if (indexes !== undefined && (!Array.isArray(indexes) || indexes.length >= limit ||
          indexes.some(i => !Number.isSafeInteger(i) || i < 1 || i > limit) || new Set(indexes).size !== indexes.length))
        throw Error("隐藏行列需要有效且不重复的编号，并保留至少一行或一列可见");
    }
    if (sheet.filterHeaderRow !== undefined && (!Number.isSafeInteger(sheet.filterHeaderRow) ||
        sheet.filterHeaderRow < 1 || sheet.filterHeaderRow > MAX_ROWS)) throw Error("筛选表头行号无效");
    if (sheet.filterRange !== undefined && (typeof sheet.filterRange !== "string" ||
        workbookRange(sheet.filterRange).top !== sheet.filterHeaderRow)) throw Error("筛选区域与表头行不一致");
    if (sheet.freeze !== undefined && (!plain(sheet.freeze) ||
        !Number.isInteger(sheet.freeze.rows) || sheet.freeze.rows < 0 || sheet.freeze.rows >= MAX_ROWS ||
        !Number.isInteger(sheet.freeze.columns) || sheet.freeze.columns < 0 || sheet.freeze.columns >= MAX_COLS))
      throw Error("冻结窗格超出工作表范围");
    if (sheet.merges !== undefined) {
      if (!Array.isArray(sheet.merges)) throw Error("合并区域需为坐标范围列表");
      const occupied = new Set();
      for (const range of sheet.merges) {
        if (typeof range !== "string" || !/^[A-Z]{1,3}[1-9]\d*:[A-Z]{1,3}[1-9]\d*$/.test(range))
          throw Error("合并范围需为 A1:B2 格式");
        const { top, bottom, left, right } = workbookRange(range);
        if (
          range !== cellAddress(top, left) + ":" + cellAddress(bottom, right) ||
          (top === bottom && left === right)
        )
          throw Error("合并范围应从左上角到右下角并包含多个单元格");
        mergedCells += (right - left + 1) * (bottom - top + 1);
        if (mergedCells > WORKBOOK_LIMITS.batchCells) throw Error("合并区域展开后超过 20 万个单元格");
        for (let r = top; r <= bottom; r++)
          for (let c = left; c <= right; c++) {
            const index = (r - 1) * MAX_COLS + c;
            if (occupied.has(index)) throw Error("工作表的合并区域不能重叠");
            occupied.add(index);
          }
      }
    }
    for (const field of ["rowHeights", "columnWidths", "filters"]) {
      if (sheet[field] === undefined) continue;
      if (!plain(sheet[field])) throw Error("工作表的行列设置格式无效");
      for (const [key, value] of Object.entries(sheet[field])) {
        if (field === "rowHeights") {
          if (!/^[1-9]\d*$/.test(key)) throw Error("行高需要有效的行号");
          coordinate("A" + key);
        } else {
          if (!/^[A-Z]{1,3}$/.test(key)) throw Error("列设置需要大写列名");
          coordinate(key + "1");
        }
        if (field !== "filters" && (!Number.isFinite(value) || value < 0))
          throw Error("行高和列宽应为非负数字");
        if (field === "filters" && !validFilter(value, MAX_ROWS)) throw Error("列筛选条件无效");
      }
    }
    for (const address in sheet.cells) {
      const cell = sheet.cells[address];
      if (++cells > WORKBOOK_LIMITS.cells) throw Error(workbookCellLimitMessage);
      if (!/^[A-Z]{1,3}[1-9]\d*$/.test(address)) throw Error("单元格坐标需使用大写 A1 格式");
      coordinate(address);
      checkCell(cell);
      if (cell.style === null) throw Error("空单元格样式应省略 style");
      if (
        cell.excelStyle !== undefined &&
        (!Number.isSafeInteger(cell.excelStyle) || !book.excelStyles?.[cell.excelStyle])
      )
        throw Error("单元格引用了不存在的工作簿样式");
    }
  }
  return book;
}
export function sheetBounds(sheet) {
  let rows = 0,
    columns = 0;
  for (const key of Object.keys(sheet.cells)) {
    const { row, column } = coordinate(key);
    rows = Math.max(rows, row);
    columns = Math.max(columns, column);
  }
  for (const range of sheet.merges ?? []) {
    const { bottom, right } = workbookRange(range);
    rows = Math.max(rows, bottom);
    columns = Math.max(columns, right);
  }
  return { rows, columns };
}
export function workbookSummary(book, { includeFirstRow = true } = {}) {
  let remaining = includeFirstRow ? 4096 : 0;
  return book.sheets.map(sheet => {
    const { id, name } = sheet;
    const bounds = sheetBounds(sheet);
    const firstRow = {};
    for (let col = 1; col <= Math.min(bounds.columns, 24) && remaining > 0; col++) {
      const address = cellAddress(1, col), value = sheet.cells[address]?.value;
      if (typeof value !== "string" || !value.trim()) continue;
      firstRow[address] = value.trim().slice(0, Math.min(64, remaining));
      remaining -= firstRow[address].length + address.length + 6;
    }
    return { id, name, ...bounds, ...mergeSummary(sheet.merges ?? []), ...(Object.keys(firstRow).length && { first_row: firstRow }) };
  });
}
function setCells(sheet, changes, formulas) {
  if (!Array.isArray(changes) || !changes.length) throw Error("set_cells 至少需要一个单元格");
  const cells = { ...sheet.cells };
  for (const { address, ...update } of changes) {
    const { row, column } = coordinate(address),
      key = cellAddress(row, column);
    const cell = { ...cells[key] };
    const onlyStyle =
      Object.hasOwn(update, "style") && !Object.hasOwn(update, "value") && !Object.hasOwn(update, "formula");
    if (!onlyStyle) {
      checkCell(update);
      if (update.formula != null || (update.value != null && update.value !== "")) {
        const anchor = coveredCellAnchor(sheet, key);
        if (anchor) throw Error(key + " 位于合并区域内。写入显示内容请使用左上格 " + anchor + "，需要独立填写时先 unmerge_cells");
      }
      delete cell.value;
      delete cell.formula;
      delete cell.excelError;
      delete cell.excelValue;
      if (update.formula != null) cell.formula = update.formula;
      else if (update.value != null && update.value !== "") cell.value = update.value;
      if (update.excelError && cell.value != null) cell.excelError = true;
      if (update.excelValue && cell.value != null) cell.excelValue = update.excelValue;
    }
    if (Object.hasOwn(update, "style")) {
      if (update.style === null) {
        delete cell.style;
        delete cell.excelStyle;
      } else {
        if (!plain(update.style)) throw Error("单元格样式需为对象");
        cell.style = { ...cell.style, ...update.style };
      }
    }
    if (formulas && cell.formula && (!onlyStyle || formulas.has(cells[key]))) formulas.add(cell);
    if (Object.keys(cell).length) cells[key] = cell;
    else delete cells[key];
  }
  return { ...sheet, cells };
}
function resizeSheet(sheet, op, mapRange) {
  const rows = op.op.endsWith("_rows"),
    insert = op.op.startsWith("insert_");
  const at = op.at,
    count = op.count ?? 1,
    limit = rows ? MAX_ROWS : MAX_COLS;
  if (
    !Number.isSafeInteger(at) ||
    at < 1 ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    at + count - 1 > limit
  )
    throw Error("行列操作需提供有效的起点 at 和数量 count，二者从 1 开始");
  const map = mapRange ?? ((a, b) => moveInterval(a, b, at, count, insert));
  function move(a, b = a) {
    const changed = map(a, b);
    if (changed && Math.max(...changed) > limit) throw Error("插入后会超出工作表范围");
    return changed;
  }
  const out = { ...sheet, cells: {} };
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const { row, column } = coordinate(key),
      x = move(rows ? row : column);
    if (x) out.cells[cellAddress(rows ? x[0] : row, rows ? column : x[0])] = cell;
  }
  if (rows && filterHeaderRow(sheet)) {
    const header = move(filterHeaderRow(sheet));
    if (header) out.filterHeaderRow = header[0];
    else {
      delete out.filterHeaderRow;
      delete out.filters;
    }
  }
  if (sheet.filterRange) {
    const {top, bottom, left, right} = workbookRange(sheet.filterRange);
    const interval = map(rows ? top : left, rows ? bottom : right);
    if (out.filterHeaderRow && interval && interval[0] <= limit) {
      const last = Math.min(interval[1], limit);
      const start = cellAddress(rows ? interval[0] : top, rows ? left : interval[0]);
      const end = cellAddress(rows ? last : bottom, rows ? right : last);
      out.filterRange = start + ":" + end;
    } else {
      delete out.filterRange;
      delete out.filterHeaderRow;
      delete out.filters;
    }
  }
  const dimension = rows ? "rows" : "columns";
  const frozen = sheet.freeze?.[dimension];
  if (frozen && at <= frozen) out.freeze = {...sheet.freeze,
    [dimension]: insert ? Math.min(limit - 1, frozen + count) : (map(1, frozen)?.[1] ?? 0)};
  const hidden = rows ? "hiddenRows" : "hiddenColumns";
  if (sheet[hidden]) out[hidden] = sheet[hidden].flatMap(index => move(index)?.slice(0, 1) ?? []);
  if (sheet.merges)
    out.merges = sheet.merges.flatMap((range) => {
      const { top, bottom, left, right } = workbookRange(range);
      const x = rows ? move(top, bottom) : move(left, right);
      if (!x) return [];
      const a = cellAddress(rows ? x[0] : top, rows ? left : x[0]),
        b = cellAddress(rows ? x[1] : bottom, rows ? right : x[1]);
      return a === b ? [] : [a + ":" + b];
    });
  for (const field of rows ? ["rowHeights"] : ["columnWidths", "filters"]) {
    if (!out[field]) continue;
    out[field] = {};
    for (const [key, value] of Object.entries(sheet[field])) {
      const x = move(rows ? Number(key) : coordinate(key + "1").column);
      if (x) out[field][rows ? x[0] : cellAddress(1, x[0]).slice(0, -1)] = value;
    }
  }
  if (rows && out.filters && Object.values(out.filters).some(rule => rule?.hiddenRows)) {
    out.filters = { ...out.filters };
    for (const [column, rule] of Object.entries(out.filters)) {
      if (rule?.hiddenRows) out.filters[column] = { ...rule,
        hiddenRows: rule.hiddenRows.flatMap(index => move(index)?.slice(0, 1) ?? []) };
    }
  }
  return out;
}
function rewriteSheet(sheet, target, op, adjustSpan, formulas) {
  let cells = sheet.cells;
  for (const [key, cell] of Object.entries(cells)) {
    if (!cell.formula) continue;
    const formula = restructureFormula(cell.formula, sheet.name, target, op, adjustSpan);
    if (formula !== cell.formula) {
      if (cells === sheet.cells) cells = { ...cells };
      cells[key] = { ...cell, formula };
      formulas?.add(cells[key]);
    }
  }
  return cells === sheet.cells ? sheet : { ...sheet, cells };
}

// Visible grid rows are sorted, zero-based indexes. Build one mapping so a
// filter selecting alternating rows still moves each stored cell only once.
export function deleteFilteredRows(book, sheet, rows) {
  if (!rows.length) return book;
  const op = { op: "delete_rows", at: rows[0] + 1, count: rows.length };
  const last = rows.at(-1) + 1;
  const removed = new Uint32Array(last + 1);
  for (const row of rows) removed[row + 1] = 1;
  for (let i = 1; i <= last; i++) removed[i] += removed[i - 1];
  const through = row => removed[Math.min(row, last)];
  function map(a, b) {
    const start = a - through(a - 1), end = b - through(b);
    return start <= end ? [start, end] : null;
  }
  function adjustSpan(lo, hi, _at, _count, limit, cell) {
    const span = map(lo + 1, hi + 1);
    if (!span) return null;
    return [span[0] - 1, !cell && hi === limit - 1 ? hi : span[1] - 1];
  }
  const resized = resizeSheet(sheet, op, map);
  return validateWorkbook({ ...book, sheets: book.sheets.map(s =>
    rewriteSheet(s === sheet ? resized : s, sheet.name, op, adjustSpan)) });
}
function availableName(book, name, except, operation) {
  checkName(name);
  if (book.sheets.some((s) => s !== except && s.name.toLowerCase() === name.toLowerCase())) {
    const retry = operation === "query_to_sheet"
      ? "本批操作已全部回滚，base_version 仍有效。query_to_sheet 会自动创建汇总表。若本批先用 add_sheet 建了同名表，移除该 add_sheet 后重试。若提交前已有同名表，用 read_online_file({id}) 查看 sheets，选择未使用的新表名。"
      : "";
    throw Error("工作表名称已存在：" + name + "。" + retry);
  }
}
function prepareFill(operation, remaining) {
  const box = workbookRange(operation.range);
  const count = (box.bottom - box.top + 1) * (box.right - box.left + 1);
  if (count > remaining) throw Error("填充超过工作簿单批 20 万个单元格的容量，请缩小范围");
  const inputs = ["formula", "value", "series"].filter(key => Object.hasOwn(operation, key));
  if (inputs.length > 1 || (!inputs.length && !Object.hasOwn(operation, "style")))
    throw Error("填充范围需要 value、formula、series 三选一，也可单独使用 style。清空值请传 value:null");
  const cell = {};
  for (const key of ["formula", "value", "style"])
    if (Object.hasOwn(operation, key)) cell[key] = operation[key];
  checkCell(cell);
  const sequence = inputs[0] === "series" ? workbookSeries(operation.series, box) : null;
  const sizes = new Map(), encoder = new TextEncoder();
  function byteLength(value) {
    if (typeof value !== "string") return String(value ?? "").length;
    if (!sizes.has(value)) sizes.set(value, encoder.encode(value).byteLength);
    return sizes.get(value);
  }
  const contentBytes = sequence
    ? sequence.values.reduce((sum, value) => sum + byteLength(value), 0) * (count / sequence.values.length)
    : count * byteLength(cell.formula ?? cell.value);
  if (contentBytes + count * (cell.style ? byteLength(JSON.stringify(cell.style)) : 0) > workspaceSaveBytes)
    throw Error("本次填充的值、公式和样式展开后超过 128 MiB，请分段填充");
  return { box: { ...box, count }, cell, sequence };
}
export function workbookFillBounds(operation, remaining = WORKBOOK_LIMITS.batchCells) {
  return prepareFill(operation, remaining).box;
}
export function* workbookRangeUpdates(operation, remaining = WORKBOOK_LIMITS.batchCells) {
  const { box: { top, bottom, left, right }, cell, sequence } = prepareFill(operation, remaining);
  for (let row = top; row <= bottom; row++) {
    for (let column = left; column <= right; column++) {
      const update = { ...cell, address: cellAddress(row, column) };
      if (cell.formula) update.formula = translateFormula(cell.formula, row - top, column - left);
      if (sequence) update.value = sequence.values[sequence.axis === "row" ? row - top : column - left];
      yield update;
    }
  }
}
export function applyWorkbookOperations(book, operations, querySheetCells, { writtenFormulas, resolveCells } = {}) {
  if (!Array.isArray(operations) || !operations.length) throw Error("请提供工作簿操作");
  let sheets = [...book.sheets];
  let remainingCells = WORKBOOK_LIMITS.batchCells;
  forEachTableOperation(operations, op => {
    if (op.op === "add_sheet" || (op.op === "query_to_sheet" && querySheetCells)) {
      availableName({ sheets }, op.name, undefined, op.op);
      let n = 1;
      while (sheets.some((s) => [s.name.toLowerCase(), s.id.toLowerCase()].includes("sheet-" + n))) n++;
      let added = { id: "sheet-" + n, name: op.name, cells: {} };
      if (op.op === "query_to_sheet") {
        const cells = querySheetCells({ ...book, sheets }, op);
        if (cells.length > remainingCells) throw Error("单批操作最多修改 20 万个单元格");
        added = setCells(added, cells);
        remainingCells -= cells.length;
      }
      sheets.push(added);
      return;
    }
    const sheet = workbookSheet({ sheets }, op.sheet);
    const index = sheets.indexOf(sheet);
    if (op.op === "merge_cells" || op.op === "unmerge_cells") {
      sheets[index] = changeWorkbookMerge(sheet, op, WORKBOOK_LIMITS.batchCells);
      return;
    }
    if (resolveCells && (op.op === "copy_values" || op.op === "sort_range" || op.op === "import_file")) {
      const cells = resolveCells({ ...book, sheets }, op, remainingCells);
      if (!cells.length) return;
      op = { op: "set_cells", sheet: op.sheet, cells };
    }
    if (op.op === "set_cells" || op.op === "fill_range") {
      const updates = op.op === "fill_range" ? [...workbookRangeUpdates(op, remainingCells)] : op.cells;
      if (updates?.length > remainingCells) throw Error("单批操作最多修改 20 万个单元格");
      const writable = op.op === "fill_range" && op.only_empty ?
        updates.filter(edit => !coveredCellAnchor(sheet, edit.address) && cellText(sheet.cells[edit.address]) === "") : updates;
      if (writable?.length || op.op === "set_cells") sheets[index] = setCells(sheet, writable, writtenFormulas);
      remainingCells -= updates.length;
      return;
    }
    if (op.op === "rename_sheet") availableName({ sheets }, op.name, sheet);
    else if (op.op === "delete_sheet") {
      if (sheets.length === 1) throw Error("工作簿至少保留一张工作表");
    } else if (["insert_rows", "insert_columns", "delete_rows", "delete_columns"].includes(op.op))
      sheets[index] = resizeSheet(sheet, op);
    else throw Error("未知的工作表操作 " + op.op);
    sheets = sheets.map((s) => rewriteSheet(s, sheet.name, op, undefined, writtenFormulas));
    if (op.op === "rename_sheet") sheets[index] = { ...sheets[index], name: op.name };
    if (op.op === "delete_sheet") sheets.splice(index, 1);
  });
  return validateWorkbook({ ...book, sheets });
}
