import { cellAddress, cellIndices } from "./table-cells.mjs";
import { workbookDelta } from "./workbook-delta.mjs";

// Cell choices survive a bulk decision. Structural edits and their moved cells
// travel together so a rejected insertion cannot overwrite a neighbouring row.
export function workbookReviewParts(base, next, edit) {
  const before = workbookDelta(base, next, edit, true), after = workbookDelta(base, next, edit, false);
  const withoutCells = book => book.sheets.map(({cells, ...metadata}) => metadata);
  const structure = edit?.batches.some(batch => batch.some(op => !["set_cells","fill_range"].includes(op.op))) ||
    JSON.stringify(withoutCells(base)) !== JSON.stringify(withoutCells(next));
  const oldSheets = new Map(base.sheets.map(sheet => [sheet.id, sheet]));
  const newSheets = new Map(next.sheets.map(sheet => [sheet.id, sheet]));
  const mergeChanges = new Map();
  for (const sheet of next.sheets) {
    const old = oldSheets.get(sheet.id);
    if (!old) continue;
    const left = new Set(old.merges), right = new Set(sheet.merges);
    const changed = [...left].filter(range => !right.has(range)).concat([...right].filter(range => !left.has(range)));
    if (changed.length) mergeChanges.set(sheet.id, changed.map(range => {
      const [a,b=a] = range.split(":"); return [cellIndices(a),cellIndices(b)];
    }));
  }
  function delta(original, sheet, row, col) {
    const mark = (original ? before : after)(sheet, row, col);
    const merged = row != null && col != null && mergeChanges.get(sheet.id)?.some(([a,b]) =>
      row >= a.row && row <= b.row && col >= a.column && col <= b.column);
    if (!mark && !merged) return;
    const key = row != null && col != null && cellAddress(row + 1, col + 1);
    const coupled = !key || merged || mark?.structural || (structure &&
      (oldSheets.get(sheet.id)?.cells[key]?.formula || newSheets.get(sheet.id)?.cells[key]?.formula));
    return {...mark, kind: mark?.kind ?? (original ? "remove" : "add"),
      part: coupled ? "structure" : JSON.stringify([sheet.id,key])};
  }
  let independent;
  function cellParts() {
    if (independent) return independent;
    independent = new Map();
    for (const sheet of next.sheets) {
      const old = oldSheets.get(sheet.id);
      if (!old) continue;
      const visit = key => {
        const previous = old.cells[key], current = sheet.cells[key];
        if (previous === current || JSON.stringify(previous) === JSON.stringify(current)) return;
        const {row,column} = cellIndices(key);
        const mark = delta(false,sheet,row,column);
        if (mark && mark.part !== "structure") independent.set(mark.part, [sheet.id,key]);
      };
      for (const key of Object.keys(sheet.cells)) visit(key);
      for (const key of Object.keys(old.cells)) if (!Object.hasOwn(sheet.cells,key)) visit(key);
    }
    return independent;
  }
  function materialize(choices, keep) {
    if (!Object.keys(choices).length) return keep ? next : base;
    const useNext = (choices.structure ?? (keep ? "keep" : "undo")) === "keep";
    const template = useNext ? next : base, other = useNext ? oldSheets : newSheets;
    const edits = new Map();
    for (const [id, [sheetId,key]] of cellParts()) {
      if (((choices[id] ?? (keep ? "keep" : "undo")) === "keep") === useNext) continue;
      if (!edits.has(sheetId)) edits.set(sheetId, []);
      edits.get(sheetId).push(key);
    }
    if (!edits.size) return template;
    return {...template,sheets:template.sheets.map(sheet => {
      if (!edits.has(sheet.id)) return sheet;
      const cells = {...sheet.cells};
      for (const key of edits.get(sheet.id)) {
        const cell = other.get(sheet.id)?.cells[key];
        if (cell) cells[key] = cell; else delete cells[key];
      }
      return {...sheet,cells};
    })};
  }
  return {delta, materialize, count: () => cellParts().size + Number(Boolean(structure))};
}
