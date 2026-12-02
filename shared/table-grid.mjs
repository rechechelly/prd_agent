import { cellAddress } from "./table-cells.mjs";

export const maxTableSlots = 250000;

export function buildTableGrid(rows, cellsIn, spans) {
  const height = rows.length, matrix = rows.map(() => []);
  const cells = new Map(), byNode = new Map();
  let width = 0, groupEnd = 0;
  for (let row = 0; row < height; row++) {
    if (row === groupEnd) {
      while (groupEnd < height && rows[groupEnd].parentNode === rows[row].parentNode) groupEnd++;
    }
    let column = 0;
    for (const node of cellsIn(rows[row])) {
      while (matrix[row][column]) column++;
      const { colspan, rowspan } = spans(node, groupEnd - row);
      if (row + rowspan > groupEnd) throw Error("合并单元格跨出了所属表格分区，请先校正 rowspan");
      width = Math.max(width, column + colspan);
      if (height * width > maxTableSlots) throw Error("目标表格过大，无法安全展开合并单元格");
      const entry = {node, row, column, rowspan, colspan};
      cells.set(cellAddress(row + 1, column + 1), entry);
      byNode.set(node, entry);
      for (let r = row; r < row + rowspan; r++) {
        for (let c = column; c < column + colspan; c++) {
          if (matrix[r][c]) throw Error("目标表格的合并单元格相互重叠，请先校正原表");
          matrix[r][c] = node;
        }
      }
      column += colspan;
    }
  }
  return {rows, width, height, cells, byNode, matrix};
}
