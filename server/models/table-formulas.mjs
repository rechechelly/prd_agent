import { maxCompletionChanges, targetChars } from "../../shared/completion-targets.mjs";
import { calculateCell, missingAmountInputs, parseAmount } from "./table-calculation.mjs";

const operators = new Map([
  ...["*", "×", "乘", "乘以"].map(sign => [sign, "product"]),
  ...["+", "加", "加上"].map(sign => [sign, "sum"]),
  ...["-", "−", "减", "减去"].map(sign => [sign, "difference"]),
  ...["/", "÷", "除以"].map(sign => [sign, "quotient"]),
]);
const normalize = text => text.normalize("NFKC").replace(/\s+/g, "").toLowerCase();

// Only verify a literal assignment between three named columns in this table's lead-in.
function columnRules(leadIn, headers) {
  const names = new Map(), rules = new Map();
  // Limits in a neighboring paragraph can qualify an otherwise simple equality.
  if (/(?:如果|若|当.+时|除外|例外|除非|仅当|否则|额外折扣|封顶|阶梯|四舍五入|取整|保留(?:\d+|[一二两三四])位|\b(?:unless|except|round(?:ed|ing)?)\b)/i.test(leadIn)) return rules;
  for (const [column, raw] of headers) {
    const header = normalize(raw);
    for (const name of new Set([header, header.replace(/\([^()]+\)$/, "")])) {
      if (name) names.set(name, names.has(name) ? null : column);
    }
  }
  for (const sentence of leadIn.split(/[。；;\n]/)) {
    const assignment = /^(?:(?:计算)?规则:)?(?:每行|各行|逐行|本行)?([^=,]+?)(?:=|等于)([^=,]+)(?:,.*)?$/.exec(normalize(sentence));
    if (!assignment) continue;
    const target = names.get(assignment[1]);
    if (!target) continue;
    const candidates = [];
    for (const [name, left] of names) {
      if (!left || !assignment[2].startsWith(name)) continue;
      const remainder = assignment[2].slice(name.length);
      for (const [sign, op] of operators) {
        if (!remainder.startsWith(sign)) continue;
        const right = names.get(remainder.slice(sign.length));
        if (right && left !== target && right !== target) candidates.push({op, left, right});
      }
    }
    const rule = candidates.length === 1 ? candidates[0] : null;
    const previous = rules.get(target);
    if (previous === undefined) rules.set(target, rule);
    else if (!rule || previous?.left !== rule.left || previous?.right !== rule.right || previous?.op !== rule.op) rules.set(target, null);
  }
  return rules;
}

export function explicitRowCalculations(input, targets, grid) {
  if (!input.documentLayout || !grid || !targets.length) return [];
  const proposals = [];
  let remaining = targetChars;
  const tables = input.tables ?? (input.table ? [input.table] : []);
  for (const table of tables) {
    if (!table?.leadIn) continue;
    const prefix = input.tables ? table.id + "." : "";
    const headers = [], populated = new Set();
    for (const [key, text] of Object.entries(grid.cells)) {
      if (!text.trim() || !key.startsWith(prefix)) continue;
      const match = /^([A-Z]+)(\d+)$/.exec(key.slice(prefix.length));
      if (!match) continue;
      if (match[2] === "1") headers.push([match[1], text]);
      else populated.add(match[2]);
    }
    const rules = columnRules(String(table.leadIn).slice(-1500), headers);
    for (const {key:target, text} of targets) {
      if (!target.startsWith(prefix) || grid.cells[target] !== text) continue;
      const match = /^([A-Z]+)(\d+)$/.exec(target.slice(prefix.length));
      if (!match || !populated.has(match[2])) continue;
      const [, column, row] = match, rule = rules.get(column);
      if (!rule || /小计$|^(?:合计|总合计|总计|总结|subtotal|total)$/i.test(grid.cells[prefix + "A" + row]?.trim() || "")) continue;
      const refs = [rule.left, rule.right].map(col => prefix + col + row);
      if (missingAmountInputs(grid, target, refs)) {
        if (remaining < "数据缺失".length) continue;
        remaining -= "数据缺失".length;
        proposals.push({target, missing:refs});
      } else {
        const old = parseAmount(text);
        if (text && !old && text !== "数据缺失") continue;
        const calc = {op:rule.op, refs, ...(old?.unit && {unit:old.unit})};
        try {
          const value = calculateCell(calc, grid, target, !!text);
          if (value.length > remaining || old?.value.eq(parseAmount(value)?.value)) continue;
          remaining -= value.length;
          proposals.push({target, calc});
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
        }
      }
      if (proposals.length >= maxCompletionChanges) return proposals;
    }
  }
  return proposals;
}
