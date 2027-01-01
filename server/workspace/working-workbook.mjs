import { isDeepStrictEqual } from "node:util";
import { createWorkbook, validateWorkbook } from "../../shared/workbook.mjs";
import { workspaceSaveBytes } from "../../shared/workspace-files.mjs";
import { validateWorkbookWrites } from "./workbook-calculation.mjs";

export async function workbookBytes(book = createWorkbook()) {
  const { writeExcel } = await import("../../shared/excel.mjs");
  const blob = await writeExcel(book);
  return Buffer.from(await blob.arrayBuffer());
}

// XLSX stores worksheet names and indexes, not PaperSail's stable IDs. Match
// names before position, so a reorder or insertion can't steal an existing ID.
function alignSheets(previous, book) {
  const byName = new Map(previous.sheets.map(sheet => [sheet.name.toLowerCase(), sheet]));
  const aligned = book.sheets.map(sheet => byName.get(sheet.name.toLowerCase()));
  const available = new Set(previous.sheets);
  for (const sheet of aligned) available.delete(sheet);
  if (book.sheets.length === previous.sheets.length) {
    for (let i = 0; i < aligned.length; i++) {
      if (!aligned[i] && available.delete(previous.sheets[i])) aligned[i] = previous.sheets[i];
    }
  }
  return aligned;
}

// ExcelJS/OpenPyXL materialize workbook defaults even when the original
// PaperSail cell has no such overrides. Compare effective styles and leave
// unchanged style IDs alone, including when only the cell value changed.
const defaultFont = {color:{theme:1}, family:2, scheme:"minor", size:11, name:"Calibri"};
function visibleStyle(style) {
  const result = {...style};
  if (isDeepStrictEqual(result.font,defaultFont)) delete result.font;
  if (result.border && !Object.keys(result.border).length) delete result.border;
  if (result.fill?.type === "pattern" && (!result.fill.pattern || result.fill.pattern === "none"))
    delete result.fill;
  if (result.numFmt === "General") delete result.numFmt;
  return result;
}

export async function readWorkingWorkbook(bytes, previous) {
  const { readExcel, nativeStyle } = await import("../../shared/excel.mjs");
  let book;
  try {
    book = await readExcel(bytes, undefined, { maxExpandedBytes: workspaceSaveBytes * 2 });
    validateWorkbook(book);
  } catch (error) {
    throw Error("Invalid XLSX. Save a real .xlsx workbook with at least one worksheet. " + error.message);
  }
  const written = new WeakSet(), original = previous ?? { sheets: [] };
  const peers = alignSheets(original, book);
  // Preserve unmodified cells (including style IDs) so Excel serialization
  // alone does not turn a one-cell change into a workbook-wide review.
  const styles = [...(original.excelStyles || [])];
  const styleIds = new Map(styles.map((style, i) => [JSON.stringify(style), i]));
  const incoming = book.excelStyles || [];
  const normalized = incoming.map(visibleStyle);
  const remap = new Map();
  function mapStyle(index) {
    if (remap.has(index)) return remap.get(index);
    const native = incoming[index];
    const key = JSON.stringify(native);
    if (!styleIds.has(key)) styleIds.set(key, styles.push(native) - 1);
    remap.set(index,styleIds.get(key));
    return remap.get(index);
  }
  for (const [index, sheet] of book.sheets.entries()) {
    const prior = peers[index];
    if (prior) sheet.id = prior.id;
    for (const [address, cell] of Object.entries(sheet.cells)) {
      const before = prior?.cells[address];
      if (before && ((cell.excelStyle === undefined && before.excelStyle === undefined && !before.style) ||
          isDeepStrictEqual(visibleStyle(nativeStyle(before, original)), normalized[cell.excelStyle] ?? {}))) {
        if (cell.value === before.value && cell.formula === before.formula &&
            isDeepStrictEqual(cell.excelValue, before.excelValue) && !!cell.excelError === !!before.excelError) {
          sheet.cells[address] = before;
          continue;
        }
        delete cell.style;
        delete cell.excelStyle;
        if (before.style) cell.style = before.style;
        if (before.excelStyle !== undefined) cell.excelStyle = before.excelStyle;
      } else if (cell.excelStyle !== undefined) cell.excelStyle = mapStyle(cell.excelStyle);
      if (cell.formula && before?.formula !== cell.formula) written.add(cell);
    }
    if (prior && isDeepStrictEqual(prior, sheet)) book.sheets[index] = prior;
  }
  if (styles.length) book.excelStyles = styles;
  else delete book.excelStyles;
  validateWorkbook(book);
  if (previous && isDeepStrictEqual(previous,book)) book = previous;
  const describe = validateWorkbookWrites(original, book, written);
  const formulas = [];
  for (const sheet of book.sheets) {
    if (formulas.length === 8) break;
    for (const address in sheet.cells) {
      if (!written.has(sheet.cells[address])) continue;
      const { value } = describe(sheet.id, address);
      formulas.push({ cell: sheet.name + "!" + address, value: typeof value === "string" ? value.slice(0, 180) : value });
      if (formulas.length === 8) break;
    }
  }
  return { workbook: book, report: { sheets: book.sheets.length, ...(formulas.length && { formulas }) } };
}
