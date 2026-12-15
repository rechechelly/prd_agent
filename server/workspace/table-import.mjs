import { cellAddress } from "../../shared/table-cells.mjs";
import { coordinate } from "../../shared/workbook-formulas.mjs";
import { intersectingMerges, workbookRange } from "../../shared/workbook-ranges.mjs";
import { WORKBOOK_LIMITS, workbookSheet } from "../../shared/workbook.mjs";
import { extract } from "../attachments/attachments.mjs";

// Snapshot each input before changing the draft. Only ordinary cell edits, never
// paths into a temporary directory, are persisted for workbook review/replay.
export async function loadImports(operations, readFile) {
  const imports = new Map();
  let remaining = WORKBOOK_LIMITS.batchCells;
  for (const [i, op] of (operations ?? []).entries()) {
    if (op.op !== "import_file") continue;
    try {
      if (!readFile) throw Error("当前任务无法访问导入文件。");
      const ext = /\.(csv|tsv|xlsx?)$/i.exec(op.path)?.[1].toLowerCase();
      if (!ext) throw Error("path 仅支持 CSV、TSV、XLS 和 XLSX 文件。");
      if (op.source_sheet && (ext === "csv" || ext === "tsv")) throw Error("只有 Excel 文件支持 source_sheet。");
      const cell = op.cell ?? "A1";
      if (op.table === "new" && cell !== "A1") throw Error("新文档表格只能从 A1 开始。");
      const { row, column } = coordinate(cell);
      const range = op.source_range ? workbookRange(op.source_range) : undefined;
      if (range && (range.bottom - range.top + 1) * (range.right - range.left + 1) > remaining)
        throw Error("单批操作最多修改 20 万个单元格，请缩小 source_range 或分批导入。");
      const bytes = await readFile(op.path);
      const { rows, columns, source_sheet } = await extract(ext, bytes, { sheet: op.source_sheet, range, remaining });
      remaining -= rows.length * columns;
      const end = cellAddress(row + rows.length - 1, column + columns - 1);
      const area = cell + ":" + end;
      imports.set(op, {
        rows, box: workbookRange(area),
        report: { range: area, rows: rows.length, columns, ...(source_sheet && { source_sheet }) },
      });
    } catch (error) {
      throw Error(`第 ${i + 1} 项 import_file（${op.table ?? op.sheet}）失败：${error.message}`);
    }
  }
  return imports;
}

export function importedCells({ rows, box }, key) {
  return rows.flatMap((row, r) => row.map((value, c) => ({
    [key]: cellAddress(box.top + r, box.left + c), value,
  })));
}

export function importWorkbookCells(book, op, data, reports) {
  const sheet = workbookSheet(book, op.sheet);
  if (!data) throw Error("未找到本次导入数据，请检查文件。");
  if (intersectingMerges(sheet, data.box).length) throw Error("导入区域包含合并格，请先 unmerge_cells。");
  reports.push({ op: op.op, sheet: sheet.name, ...data.report });
  return importedCells(data, "address");
}
