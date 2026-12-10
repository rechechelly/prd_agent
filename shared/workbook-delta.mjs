import { cellAddress } from "./table-cells.mjs";

// Map visible coordinates between versions so a shifted row isn't reported as rewritten.
export function workbookDelta(base, next, edit, original) {
  const other = new Map((original ? next : base).sheets.map(s => [s.id, s]));
  const sheets = base.sheets.map(({ id, name }) => ({ id, name, ops: [] }));
  const initialSheets = [...sheets];
  for (const batch of edit?.batches || []) for (const op of batch) {
    if (op.op === "add_sheet") {
      let n = 1;
      while (sheets.some(s => [s.id.toLowerCase(), s.name.toLowerCase()].includes("sheet-" + n))) n++;
      const sheet = {id: "sheet-" + n, name: op.name, ops: []};
      sheets.push(sheet);
      continue;
    }
    const sheet = sheets.find(s => s.id === op.sheet) || sheets.find(s => s.name.toLowerCase() === op.sheet?.toLowerCase());
    if (!sheet) continue;
    if (op.op === "rename_sheet") sheet.name = op.name;
    if (op.op === "delete_sheet") sheets.splice(sheets.indexOf(sheet), 1);
    if (/^(insert|delete)_(rows|columns)$/.test(op.op)) sheet.ops.push(op);
  }
  const surviving = new Set(sheets);
  const byId = new Map();
  for (const sheet of initialSheets) {
    if (surviving.has(sheet)) byId.set(sheet.id, original ? sheet.ops : sheet.ops.reverse());
    else other.delete(sheet.id);
  }
  function coordinate(sheet, index, axis) {
    for (const op of byId.get(sheet.id) || []) {
      if (!op.op.endsWith(axis) || index < op.at) continue;
      const count = op.count ?? 1;
      if (op.op.startsWith("insert") === !original) {
        if (index < op.at + count) return null;
        index -= count;
      } else index += count;
    }
    return index;
  }
  return (sheet, row, col) => {
    const peer = other.get(sheet.id), kind = original ? "remove" : "add";
    const r = row == null ? undefined : coordinate(sheet, row + 1, "rows");
    const c = col == null ? undefined : coordinate(sheet, col + 1, "columns");
    if (!peer || r === null || c === null) return {kind, structural: true};
    if (row == null || col == null) return;
    const current = sheet.cells[cellAddress(row + 1, col + 1)], prior = peer.cells[cellAddress(r, c)];
    const structural = r !== row + 1 || c !== col + 1;
    if (current === prior || JSON.stringify(current) === JSON.stringify(prior)) return;
    const oldText = prior?.formula ?? prior?.value;
    if (!original && oldText != null && (current?.formula ?? current?.value ?? "") === "" && oldText !== "")
      return {kind: "remove", structural, removed: oldText};
    if (current) return {kind, structural};
    if (!original && prior) return {kind: "remove", structural, removed: prior.formula ?? prior.value ?? ""};
  };
}
