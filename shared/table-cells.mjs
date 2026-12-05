// One-based spreadsheet coordinates keep references stable even in a sparse preview.
export function columnLabel(column) {
  let letters = "";
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26))
    letters = String.fromCharCode(65 + (n - 1) % 26) + letters;
  return letters;
}

export function cellAddress(row, column) {
  return columnLabel(column) + row;
}

export function cellIndices(address) {
  const parts = /^([A-Z]{1,4})([1-9]\d*)$/.exec(address);
  if (!parts) throw RangeError("请使用 A1 或 B2 这样的单元格坐标");
  const column = Array.from(parts[1]).reduce((n,c) => n * 26 + c.charCodeAt(0) - 64, 0);
  return {row:Number(parts[2]) - 1, column:column - 1};
}

export const tableCellLimit = 1800;
export const tableTextLimit = 18000;
export const tableCellTextLimit = 1000;

export const completionTableLimit = 3;
export const referenceTableCellLimit = 512;
export const referenceTableTextLimit = 12000;

export const tableId = index => "T" + (index + 1);

export function forEachTableOperation(operations, apply) {
  for (const [index, operation] of operations.entries()) {
    try {
      apply(operation, index);
    } catch (error) {
      if (error instanceof Error) {
        const target = operation?.table ?? operation?.sheet;
        error.message = `第 ${index + 1} 项 ${operation?.op ?? ""}${target ? "（" + target + "）" : ""} 失败：${error.message}`;
      }
      throw error;
    }
  }
}
