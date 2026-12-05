import { Extension } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { Plugin } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import { Mapping } from "@tiptap/pm/transform";
import { documentCellInput, documentTableValues } from "../../shared/document-cell-formulas.mjs";
import { cellAddress } from "../../shared/table-cells.mjs";
import { restructureFormula } from "../../shared/workbook-formulas.mjs";
import { formulaCellEditor } from "./formula-cell-editor";

const isCell = node => ["cell", "header_cell"].includes(node?.type.spec.tableRole);
function cellText(node) {
  if (node.isText) return node.text;
  if (node.type.name === "hardBreak") return "\n";
  if (node.type.spec.tableRole === "table") return "";
  return node.children.map(cellText).join(isCell(node) ? "\n" : "");
}

function plainParagraph(cell) {
  const paragraph = cell.firstChild;
  return cell.childCount === 1 && paragraph.type.name === "paragraph" && paragraph.children.every(child => child.isText)
    ? paragraph : null;
}

function cellAttribute(name, attribute, valid) {
  return {
    default: null,
    parseHTML(element) {
      const value = element.getAttribute(attribute);
      return value && valid(value) ? value : null;
    },
    renderHTML: attrs => attrs[name] ? { [attribute]:attrs[name] } : {},
  };
}

export function rebaseTableFormulas(tr, start, op) {
  const table = tr.doc.nodeAt(start - 1);
  table.forEach((row, rowOffset) => row.forEach((cell, cellOffset) => {
    const formula = cell.attrs.formula;
    if (!formula) return;
    const next = restructureFormula(formula, "table", "table", op);
    if (next !== formula) tr.setNodeAttribute(start + rowOffset + 1 + cellOffset, "formula", next);
  }));
}

function visitTableCells(table, visit) {
  const map = TableMap.get(table);
  table.forEach((row, rowOffset, r) => {
    let c = 0;
    row.forEach((cell, cellOffset) => {
      const offset = rowOffset + 1 + cellOffset;
      while (c < map.width && map.map[r * map.width + c] !== offset) c++;
      if (c === map.width) return;
      visit(cell, offset, cellAddress(r + 1, c + 1));
      c += cell.attrs.colspan;
    });
  });
}

const formulaReaders = new WeakMap();

export function documentCellValue(table, cell, row, column) {
  if (!cell.attrs.formula) return documentCellInput(cellText(cell), cell.attrs.cellType).value;
  let describe = formulaReaders.get(table);
  if (!describe) {
    const cells = {};
    visitTableCells(table, (node, offset, address) => {
      cells[address] = documentCellInput(cellText(node), node.attrs.cellType, node.attrs.formula);
    });
    describe = documentTableValues(cells);
    formulaReaders.set(table, describe);
  }
  return describe(cellAddress(row + 1, column + 1)).value;
}

function updateTable(tr, table, start, previousCell) {
  if (!table.children.some(row => row.children.some(cell => cell.attrs.formula || cell.attrs.cellType))) return;
  const cells = {}, formulas = [];
  visitTableCells(table, (cell, offset, address) => {
    const pos = start + offset, text = cellText(cell);
    let { formula, cellType } = cell.attrs;
    if (formula || cellType) {
      const before = previousCell(pos);
      if (isCell(before) && before.attrs.formula === formula && before.attrs.cellType === cellType &&
          !before.content.eq(cell.content) &&
          (cellText(before) !== text || (formula && !plainParagraph(cell)))) {
        if (formula) {
          formula = null;
          tr.setNodeAttribute(tr.mapping.map(pos), "formula", null);
        }
        if (cellType && (cellType !== "text" || !text)) {
          cellType = null;
          tr.setNodeAttribute(tr.mapping.map(pos), "cellType", null);
        }
      }
    }
    cells[address] = documentCellInput(text, cellType, formula);
    if (formula && plainParagraph(cell)) formulas.push({ address, pos, text, paragraph:cell.firstChild });
  });
  if (!formulas.length) return;
  const describe = documentTableValues(cells);
  for (const { address, pos, text, paragraph } of formulas) {
    const { display } = describe(address);
    if (display === text) continue;
    const from = tr.mapping.map(pos + 2);
    const content = display ? tr.doc.type.schema.text(display, paragraph.firstChild?.marks) : [];
    tr.replaceWith(from, from + paragraph.content.size, content);
  }
  formulaReaders.set(tr.doc.nodeAt(tr.mapping.map(start - 1)), describe);
}

export const documentFormulaPlugin = new Plugin({
  appendTransaction(transactions, before, state) {
    if (!transactions.some(tr => tr.docChanged)) return;
    const back = new Mapping();
    for (const tr of transactions.toReversed()) back.appendMappingInverted(tr.mapping);
    const previousNode = pos => {
      const mapped = back.mapResult(pos);
      return mapped.deleted ? null : before.doc.nodeAt(mapped.pos);
    };
    const previousCell = transactions.some(isHistoryTransaction) ? () => null : previousNode;
    const tr = state.tr;
    state.doc.descendants((node, pos) => {
      if (node.isTextblock || node.isLeaf || previousNode(pos) === node) return false;
      if (node.type.spec.tableRole === "table") updateTable(tr, node, pos + 1, previousCell);
    });
    if (tr.docChanged) return tr;
  },
});

export const DocumentCellFormulas = Extension.create({
  name: "documentCellFormulas",
  priority: 110,
  addGlobalAttributes: () => [{ types:["tableCell", "tableHeader"], attributes:{
    formula: cellAttribute("formula", "data-formula", value => value.startsWith("=") && value.length <= 8192),
    cellType: cellAttribute("cellType", "data-cell-type", value => ["text", "number", "boolean"].includes(value)),
  } }],
  addKeyboardShortcuts() {
    return { Enter: () => {
      const { state, view } = this.editor, { $from, empty } = state.selection;
      if (!empty || $from.depth < 2 || view.composing) return false;
      const cell = $from.node(-1);
      if (!isCell(cell) || !plainParagraph(cell) || cell.attrs.formula || cell.attrs.cellType === "text") return false;
      const formula = cell.textContent.trim();
      if (!formula.startsWith("=") || formula.length < 2 || formula.length > 8192) return false;
      const pos = $from.before($from.depth - 1);
      view.dispatch(state.tr.setNodeAttribute(pos, "cellType", null).setNodeAttribute(pos, "formula", formula));
      return true;
    } };
  },
  addProseMirrorPlugins: () => [documentFormulaPlugin, formulaCellEditor],
});
