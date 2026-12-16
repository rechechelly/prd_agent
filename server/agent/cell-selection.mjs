import { serializeOuter } from "parse5";
import { fault } from "../storage.mjs";
import { applyTableStructure, isTableCell, tableGrid, tableRows } from "./table-structure.mjs";
import { selectionImageIds } from "./cell-images.mjs";
import { cellText, describeCells, formulaAudit, isCellEdit, recalculateCells, tableEntries, updateCells } from "./cell-content.mjs";
import { forEachTableOperation, tableId } from "../../shared/table-cells.mjs";
import { documentTableAt } from "./document-tables.mjs";

function tableAt(html, index) {
  return documentTableAt(html,index) ?? mismatch();
}

function mismatch() {
  fault("表格选区或正文已变化，请重新选择", 409);
}

// Rebind to physical HTML coordinates after a structural edit. Plain value edits
// can use these same coordinates even in imported tables with irregular spans.
function gridPlaces(grid, selected) {
  const columns = new Map();
  for (const row of grid.rows) row.childNodes.filter(isTableCell).forEach((node,i) => columns.set(node,i));
  const places = [], headers = new Map();
  for (const [address,{node,row,column}] of grid.cells) {
    if (row === 0) headers.set(node, {header:cellText(node).slice(0,160),headerCell:address});
    if (selected.has(node)) places.push({address, row, column:columns.get(node), ...headers.get(grid.matrix[0][column])});
  }
  return places;
}

// Keep original bytes outside the selected cells for ordinary value edits.
function selectionParts(html, entries) {
  const gaps = [];
  let end = 0;
  for (const {node} of entries) {
    const location = node.sourceCodeLocation;
    if (!location || location.startOffset < end) mismatch();
    gaps.push(html.slice(end,location.startOffset));
    end = location.endOffset;
  }
  return [...gaps, html.slice(end)];
}

export function cellSelectionScope(ref, source) {
  if (!Number.isInteger(ref.tableIndex) || ref.tableIndex < 0 || !Array.isArray(ref.cells) ||
      !ref.cells.length || ref.cells.length > 2000) fault("请选择 1 至 2000 个单元格");
  let places = ref.cells;
  if (places.some(c => !c) || new Set(places.map(c => c.address)).size !== places.length) mismatch();
  function locate(html, coordinates = places) {
    const table = tableAt(html,ref.tableIndex);
    const rows = tableRows(table);
    const grid = tableGrid(table);
    const rowCells = new Map();
    const entries = coordinates.map(({address,row,column,header,headerCell}) => {
      if (!Number.isInteger(row) || !Number.isInteger(column) || !/^[A-Z]{1,4}[1-9]\d*$/.test(address)) mismatch();
      if (!rowCells.has(row)) rowCells.set(row,rows[row]?.childNodes.filter(isTableCell) || []);
      const node = rowCells.get(row)[column];
      if (!node?.sourceCodeLocation || grid.cells.get(address)?.node !== node) mismatch();
      return {address,node,header,headerCell};
    }).sort((a,b) => a.node.sourceCodeLocation.startOffset - b.node.sourceCodeLocation.startOffset);
    return {table, entries, references:tableEntries(grid), gaps:selectionParts(html,entries)};
  }
  const base = locate(source);
  const samples = new Map(places.map(c => [c.address,c.sample]));
  if (base.entries.some(({node,address}) => cellText(node).replace(/\s/g,"").slice(0,160) !== samples.get(address))) mismatch();
  const outside = base.table.sourceCodeLocation;
  const prefix = source.slice(0,outside.startOffset), suffix = source.slice(outside.endOffset);
  let gaps = base.gaps, structural = false, deleted = false, pending;
  function current(html) {
    if (pending?.html === html) return pending.state;
    if (deleted) {
      if (html !== prefix + suffix) mismatch();
      return {entries:[]};
    }
    const state = locate(html);
    if (state.gaps.some((s,i) => s !== gaps[i])) mismatch();
    return state;
  }
  function applyCells(entries,op,report,references,audit) {
    const changed = updateCells(entries,op,report,references,audit);
    report.changed ??= changed.size ?? changed.length;
    return changed;
  }
  async function replaceCells(html,operations,reports,save) {
    const {entries,references} = current(html);
    const changed = new Set(), audit = formulaAudit(tableId(ref.tableIndex));
    forEachTableOperation(operations, (op,i) => {
      for (const node of applyCells(entries,op,reports[i],references,audit)) changed.add(node);
      recalculateCells(references,changed,undefined,audit);
    });
    audit.errors.verify();
    if (!changed.size) return save(html);
    const patches = [...changed].sort((a,b) => a.sourceCodeLocation.startOffset - b.sourceCodeLocation.startOffset);
    let end = 0, output = "";
    for (const node of patches) {
      const loc = node.sourceCodeLocation;
      output += html.slice(end,loc.startOffset) + serializeOuter(node);
      end = loc.endOffset;
    }
    output += html.slice(end);
    const snapshot = locate(output);
    const outsideSelection = snapshot.gaps.some((s,i) => s !== gaps[i]);
    pending = {html:output,state:snapshot};
    try {
      const result = await save(output);
      gaps = snapshot.gaps;
      if (outsideSelection) structural = true;
      return result;
    } finally { pending = undefined; }
  }
  return {
    fileId:ref.id, table:tableId(ref.tableIndex), fragment:JSON.stringify(describeCells(base.entries,base.references)), cells:true,
    imageIds: base.entries.flatMap(({node}) => selectionImageIds(node)),
    read(html) {
      const state = current(html);
      return JSON.stringify(describeCells(state.entries,state.references));
    },
    verifyWrite(html) {
      current(html);
    },
    checkpoint() { return deleted ? "deleted" : structural ? places.map(p => p.address) : undefined; },
    restore(html, keys) {
      if (keys === "deleted" && html === prefix + suffix) {
        deleted = true;
        return;
      }
      if (!Array.isArray(keys) || new Set(keys).size !== keys.length) mismatch();
      const table = tableAt(html,ref.tableIndex), grid = tableGrid(table), loc = table.sourceCodeLocation;
      const selected = new Set(keys.map(k => grid.cells.get(k)?.node));
      if (selected.has(undefined)) mismatch();
      if (html.slice(0,loc.startOffset) !== prefix || html.slice(loc.endOffset) !== suffix) mismatch();
      places = gridPlaces(grid,selected);
      gaps = locate(html).gaps;
      structural = true;
    },
    async structure(html, operations, save, reports) {
      if (pending) fault("前一次表格修改仍在保存，请稍后重试", 409);
      if (operations.some(op => op?.op === "delete_table")) {
        if (operations.length !== 1) fault("删除整张表时仅传一个 delete_table 操作");
        const {table, entries} = current(html);
        if (deleted) return "选中的表格已删除";
        const count = tableRows(table).reduce((total, row) => total + row.childNodes.filter(isTableCell).length, 0);
        if (new Set(entries.map(e => e.node)).size !== count) fault("请选中整张表后再删除表格");
        const output = prefix + suffix;
        pending = {html:output, state:{entries:[]}};
        try {
          const result = await save(output);
          deleted = true;
          return result + "。已删除选中的表格";
        } finally { pending = undefined; }
      }
      if (deleted) fault("选中的表格已删除，请重新选择要编辑的表格");
      if (operations.every(isCellEdit)) return replaceCells(html,operations,reports,save);
      const {table,entries} = current(html);
      const grid = tableGrid(table);
      if (entries.some(e => grid.cells.get(e.address)?.node !== e.node)) mismatch();
      const selected = new Set(entries.map(e => e.node));
      function writable(grid) {
        return Array.from(grid.cells, ([address,cell]) => selected.has(cell.node) ? {address,...cell} : null).filter(Boolean);
      }
      const audit = formulaAudit(tableId(ref.tableIndex));
      let applied = false;
      forEachTableOperation(operations, (op,i) => {
        let structuralEdit, references;
        if (isCellEdit(op)) {
          const grid = tableGrid(table);
          references = tableEntries(grid);
          applyCells(writable(grid),op,reports[i],references,audit);
        } else {
          structuralEdit = applyTableStructure(table,selected,op);
          if (structuralEdit === false) {
            reports[i].changed = 0;
            return;
          }
          references = tableEntries(tableGrid(table));
        }
        applied = true;
        recalculateCells(references,new Set(),structuralEdit,audit);
      });
      audit.errors.verify();
      if (!applied) return "表格无变化";
      const coordinates = gridPlaces(tableGrid(table),selected);
      const next = coordinates.map(cell => cell.address);
      const output = prefix + serializeOuter(table) + suffix;
      const snapshot = locate(output,coordinates);
      pending = {html:output, state:snapshot};
      try {
        const result = await save(output);
        places = coordinates;
        gaps = snapshot.gaps;
        structural = true;
        const sample = next.length <= 16 ? next.join("、") : next[0] + " … " + next.at(-1);
        return result + "。当前选区 " + next.length + " 格" + (sample ? "（" + sample + "）" : "") +
          (next.length > 16 ? "。可用 read_online_file({id,selection:true}) 核对当前坐标" : "");
      } finally { pending = undefined; }
    },
  };
}
