import { randomUUID } from "node:crypto";
import { arr, obj, opt, str, union } from "@earendil-works/pi-schema";
import { cellAddress } from "../../shared/table-cells.mjs";
import { workbookRange, workbookSheet } from "../../shared/workbook.mjs";
import { qualifyFormula, referencedSheets } from "../../shared/workbook-formulas.mjs";
import { describeWorkbookCells } from "./spreadsheet.mjs";

const sheet = str({ pattern: "\\S" });
const formula = str({ pattern: "^=", minLength: 2, maxLength: 8192 });
const expressions = { minItems: 1, maxItems: 50 };
export const evaluateField = opt(arr(obj({ name: str({ pattern: "\\S", maxLength: 100 }), formula }), {
  ...expressions, description: "Read-only computation. Pass id, sheet or table, and evaluate with unique names and formulas. Returns results."
}));
export function calculationFields(table) {
  const target = fields => table ? union([obj({ sheet, ...fields }), obj({ table, ...fields })]) : obj({ sheet, ...fields });
  return {
    return_ranges: opt(arr(target({ range: str({ minLength: 1 }) }), {
      minItems: 1, maxItems: 50, description: "Key cells to return after edits. Up to 2,000 cells total. Prefer totals, boundaries and ranks."
    })),
    assertions: opt(arr(target({ formula, message: opt(str({ maxLength: 200 })) }), {
      ...expressions, description: "Business checks after edits. Each formula must return TRUE or the whole batch rolls back."
    })),
  };
}
export const workbookChecks = calculationFields();

// Run all expressions in one calculation pass. No source cell (including a
// blank referenced by a full-column formula) is borrowed for scratch space.
function calculation(book, expressions) {
  if (!expressions.length) return { describe: describeWorkbookCells(book), values: [] };
  const name = "calc_" + randomUUID().slice(0, 24);
  const cells = {};
  for (const [i, item] of expressions.entries()) {
    const owner = workbookSheet(book, item.sheet);
    const source = item.formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, "");
    if (/\b(?:INDIRECT\s*\(|(?:ROW|COLUMN|SHEET)\s*\(\s*\))/i.test(source))
      throw Error("临时计算请使用明确的单元格引用，不能依赖公式所在位置或 INDIRECT。");
    cells["A" + (i + 1)] = { formula: qualifyFormula(item.formula, owner.name, name) };
  }
  // The temporary sheet must not affect SHEETS() in either the user's
  // formulas or a check. Leave quoted text and explicit arguments intact.
  const project = formula => /\bSHEETS\s*\(/i.test(formula)
    ? formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|\bSHEETS\s*\(\s*\)/gi,
        token => /^SHEETS/i.test(token) ? String(book.sheets.length) : token)
    : formula;
  const describe = describeWorkbookCells({ ...book, sheets: [...book.sheets, { id: name, name, cells }] }, project);
  return { describe, values: expressions.map((_, i) => describe(name, "A" + (i + 1))) };
}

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

export function evaluateWorkbook(book, sheet, evaluate, maxChars) {
  if (new Set(evaluate.map(x => x.name)).size !== evaluate.length) throw Error("evaluate 中的 name 不能重复");
  const { values, describe } = calculation(book, evaluate.map(item => ({ ...item, sheet })));
  const results = values.map(({ value, error }, i) => ({ name: evaluate[i].name, value, ...(error && { error }) }));
  const firstError = results.findIndex(item => item.error);
  if (firstError >= 0) {
    const item = results[firstError];
    const hint = formulaHint(book, evaluate[firstError].formula, item.error);
    if (hint) item.hint = hint;
  }
  if (JSON.stringify(results).length > maxChars) throw Error("计算结果过长，请减少 evaluate 项数");
  return { results, describe };
}

function requestedCells(book, ranges) {
  const cells = [];
  for (const { sheet, range } of ranges) {
    const tab = workbookSheet(book, sheet);
    const { top, bottom, left, right } = workbookRange(range);
    if (cells.length + (bottom - top + 1) * (right - left + 1) > 2000)
      throw Error("return_ranges 最多返回 2000 格，请只指定需要核对的关键格");
    for (let r = top; r <= bottom; r++)
      for (let c = left; c <= right; c++) cells.push({ tab, cell: cellAddress(r, c) });
  }
  return cells;
}

function checkWrittenFormulas(previous, book, written, describe) {
  let hint = "";
  const summary = { formula_count: 0, error_count: 0, errors: [] };
  // Identity follows writes through moves, overwrites and deletes. Existing
  // imported formula errors elsewhere must not block an unrelated change.
  for (const tab of book.sheets) {
    if (previous.sheets.includes(tab)) continue;
    for (const key in tab.cells) {
      if (!written.has(tab.cells[key])) continue;
      summary.formula_count++;
      const { error } = describe(tab.id, key);
      if (error) {
        if (!summary.error_count) hint = formulaHint(book, tab.cells[key].formula, error);
        summary.error_count++;
        if (summary.errors.length < 8) summary.errors.push(tab.name + "!" + key + " " + error);
      }
    }
  }
  if (summary.error_count) {
    throw Error("本批已回滚。共 " + summary.error_count + " 个公式错误：" + summary.errors.join("、") + "。" + hint + "请修正后沿用原版本重试。");
  }
  return summary.formula_count;
}

export function calculationReceipt(book, { assertions = [], return_ranges = [] }, audit) {
  const requested = requestedCells(book, return_ranges);
  const { describe, values } = calculation(book, assertions);
  const count = typeof audit === "number" ? audit : checkWrittenFormulas(audit.previous, book, audit.written, describe);
  const failures = values.flatMap(({ value, error }, i) => {
    if (value === true) return [];
    const item = assertions[i];
    return [`第 ${i + 1} 项 ${item.sheet}：${item.message || item.formula.slice(0, 160)}（得到 ${error ?? JSON.stringify(value)?.slice(0, 100)}，应为 TRUE）`];
  });
  if (failures.length) {
    // Return a bounded preview of the rejected draft. A follow-up read can
    // only see the pre-edit workbook, where a newly added sheet is absent.
    const preview = requested.slice(0, 60).map(({ tab, cell }) => {
      const { value, error } = describe(tab.id, cell);
      return tab.name + "!" + cell + "=" + (error ?? JSON.stringify(value)?.slice(0, 60));
    });
    throw Error("本批已回滚，assertions 未通过：" + failures.slice(0, 8).join("、") +
      "。本次的修改均未保存，之前已成功的批次不受影响。核对校验条件和实际试算差异，沿用原版本修正本批。" +
      (preview.length ? "未保存的试算值：" + preview.join("、") : ""));
  }
  const receipt = { calculation: { formula_count: count, error_count: 0, errors: [], assertions_passed: assertions.length } };
  if (requested.length) {
    let bytes = 0;
    receipt.results = requested.map(({ tab, cell }) => {
      const { value, error } = describe(tab.id, cell);
      const result = { sheet: tab.name, cell, value, ...(error && { error }) };
      bytes += Buffer.byteLength(JSON.stringify(result)) + 1;
      if (bytes > 40000) throw Error("return_ranges 结果过长，请减少返回的单元格。整批已回滚。");
      return result;
    });
  }
  return { receipt, describe };
}
