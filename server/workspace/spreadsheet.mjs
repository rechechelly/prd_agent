import { arr, bool, int, nullable, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { cellAddress } from "../../shared/table-cells.mjs";
import {
  createWorkbook,
  workbookRange,
  workbookSheet,
  workbookSummary,
  workbookValues,
} from "../../shared/workbook.mjs";

const sheet = str({ minLength: 1, description: "工作表的 id 或名称。" });
const name = str({ minLength: 1, maxLength: 31 });
const value = nullable(union([str(), num(), bool()]));
const address = str({ pattern: "^[A-Z]{1,3}[1-9]\\d*$" });
export const workbookCellStyle = obj({
  bold: opt(bool()),
  italic: opt(bool()),
  underline: opt(bool()),
  strike: opt(bool()),
  align: opt(oneOf(["left", "center", "right"])),
  color: opt(str({maxLength:255})),
  background: opt(str({maxLength:255})),
  format: opt(oneOf(["general", "number", "currency", "percent"])),
  numberFormat: opt(str({maxLength:255})),
});
const entry = { value: opt(value), formula: opt(str({ pattern: "^=" })), style: opt(nullable(workbookCellStyle)) };
export const workbookOperations = [
  obj({
    op: oneOf(["set_cells"]),
    sheet,
    cells: arr(obj({ address, ...entry }), {
      minItems: 1,
      maxItems: 2000,
    }),
  }),
  obj({
    op: oneOf(["fill_range"]),
    sheet,
    range: str({ description: "如 C2:C200。formula 相对于左上角，自动按行列平移。" }),
    only_empty: opt(bool({description:"只填空格，保留区域内已有值和公式。"})),
    ...entry,
  }),
  obj({
    op: oneOf(["insert_rows", "delete_rows", "insert_columns", "delete_columns"]),
    sheet,
    at: int({ minimum: 1 }),
    count: opt(int({ minimum: 1 })),
  }),
  obj({ op: oneOf(["add_sheet"]), name }),
  obj({ op: oneOf(["rename_sheet"]), sheet, name }),
  obj({ op: oneOf(["delete_sheet"]), sheet }),
];

export function readWorkbook(node, sheet, range, version, maxChars) {
  const book = node.workbook ?? createWorkbook();
  const meta = { id: node.id, title: node.title, type: node.type, content_version: version };
  if (!sheet) {
    if (range) throw Error("请同时提供 sheet 和 range 来定位工作表中的范围");
    return { ...meta, sheets: workbookSummary(book) };
  }
  const tab = workbookSheet(book, sheet);
  const box = workbookRange(range ?? "A1:J15");
  if ((box.bottom - box.top + 1) * (box.right - box.left + 1) > 2000)
    throw Error("一次最多读取 2000 个格，请缩小 range");
  const value = workbookValues(book),
    cells = [];
  let size = 0;
  for (let row = box.top; row <= box.bottom; row++) {
    for (let col = box.left; col <= box.right; col++) {
      const address = cellAddress(row, col),
        cell = tab.cells[address];
      if (!cell) continue;
      const entry = {
        address,
        value: value(tab.id, address),
        ...(cell.formula && { formula: cell.formula }),
        ...(cell.style && { style: cell.style }),
      };
      size += JSON.stringify(entry).length;
      if (size > maxChars) throw Error("单元格内容超出读取预算，请缩小 range");
      cells.push(entry);
    }
  }
  return { ...meta, sheet: tab.id, name: tab.name, range: range ?? "A1:J15", cells };
}
