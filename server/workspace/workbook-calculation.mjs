import { referencedSheets, workbookCellDetails } from "../../shared/workbook-formulas.mjs";
import { FormulaErrors } from "./formula-errors.mjs";

function formulaHint(book, formula, error) {
  if (error === "#CYCLE!") return "检查公式是否引用自身，特别是横向填充后的行列引用。";
  const names = new Set(book.sheets.map(tab => tab.name.toLowerCase()));
  const missing = [...referencedSheets(formula)].find(name => !names.has(name.toLowerCase()));
  const hints = [];
  if (/\\u[0-9a-f]{4}/i.test(formula)) hints.push("公式含字面 Unicode 转义，请直接写原文。");
  if (error === "#REF!" && /\bINDIRECT\s*\(/i.test(formula))
    hints.push("动态地址无法解析。请按实际表名写直接引用，例如 '01月'!$B$2:$B$100，每张表分别填充。");
  else if (missing || error === "#REF!") {
    if (missing) hints.push("工作簿内找不到工作表 " + JSON.stringify(missing.slice(0, 80)) + "。");
    hints.push("检查引用范围。跨文件先用 copy_values 复制到当前工作簿空白区，再引用复制后的坐标。");
  }
  if (/\b(?:MIN|MAX)\s*\(/i.test(formula) && /\bIF\s*\(/i.test(formula))
    hints.push('条件极值可用辅助列逐项计算，不符合条件返回空字符串，再用 IF(COUNT(E2:G2),MIN(E2:G2),0) 这类区域公式。');
  if (!hints.length && error === "#ERROR!") hints.push("检查公式语法、引号和括号，复杂表达式请拆为辅助列。");
  return hints.join("");
}

export function validateWorkbookWrites(previous, book, written, { creating }) {
  const describe = workbookCellDetails(book);
  let hint = "";
  const errors = new FormulaErrors();
  // Identity follows writes through moves, overwrites and deletes. Existing
  // imported formula errors elsewhere must not block an unrelated change.
  for (const tab of book.sheets) {
    if (previous.sheets.includes(tab)) continue;
    for (const key in tab.cells) {
      if (!written.has(tab.cells[key])) continue;
      const { error } = describe(tab.id, key);
      if (error) {
        if (!errors.count) hint = formulaHint(book, tab.cells[key].formula, error);
        errors.add(tab.name, key, tab.cells[key].formula, error);
      }
    }
  }
  errors.verify({ hint, creating });
  return describe;
}
