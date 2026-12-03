import { maxCompletionChanges } from "../../shared/completion-targets.mjs";
import { calculateCell, isAdditiveHeader, isSubtotalLabel, missingAmountInputs, parseAmount, referenceCells } from "./table-calculation.mjs";

const operators = new Map([
  ...["*", "×", "乘", "乘以"].map(sign => [sign, "product"]),
  ...["+", "加", "加上"].map(sign => [sign, "sum"]),
  ...["-", "−", "减", "减去"].map(sign => [sign, "difference"]),
  ...["/", "÷", "除以"].map(sign => [sign, "quotient"]),
]);
const normalize = text => text.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
const bareHeader = header => header.replace(/\([^()]+\)$/, "");
const tableHeaders = table => Object.entries(table.cells)
  .filter(([cell]) => /^[A-Z]+1$/.test(cell)).map(([cell,text]) => [cell.slice(0,-1),text]);

// A bare total can be reconstructed only for the same detail field covered in every row of every named table.
function completeTotalRefs(tables, proposals, columns) {
  const refs = [];
  const proposed = new Set(proposals.filter(edit => edit.calc || parseAmount(edit.new_text)).map(edit => edit.target));
  let header;
  for (const [i,table] of tables.entries()) {
    const col = columns[i];
    if (!col || table.height < 2 || Object.keys(table.cells).length !== table.width * table.height) return;
    const name = normalize(table.cells[col + "1"]);
    if (!isAdditiveHeader(name) || (header && header !== name)) return;
    header = name;
    for (let r = 2; r <= table.height; r++) {
      const target = table.id + "." + col + r;
      if ((!proposed.has(target) && !parseAmount(table.cells[col + r])) ||
          !table.cells["A" + r]?.trim() || isSubtotalLabel(table.cells["A" + r])) return;
      refs.push(target);
    }
  }
  return refs;
}

// Only ordinary whole-table totals have implicit operands. A filtered or adjusted total needs the model's formula.
function wholeTotalColumns(input, label) {
  if (!input.tables?.length) return;
  const clauses = normalize(String(input.before || "").slice(-1500)).replace(/["“”「」]/g,"").split(/[。；;,]/).filter(Boolean);
  if (clauses.some(c => /(?:只|仅)(?:汇总|统计)|排除|除外|(?:另加|加上|[+＋])\d/.test(c))) return false;
  const last = clauses.at(-1) || "";
  const [,group,metric] = last.match(/^(?:请|并|最后)?(?:汇总|合并|合计|加总)(.+?)(?:的)?(金额|费用|成本|数量)$/) ?? [];
  const count = input.tables.length;
  const counts = new Set([String(count), ["零","一","二","三"][count], ...(count === 2 ? ["两"] : [])]);
  const tableScope = /^(?:所有|全部|各|([\d一二两三]+))(?:张)?表/;
  const scopeOf = words => {
    const match = words.match(tableScope);
    return match && (!match[1] || counts.has(match[1])) ? match[0] : undefined;
  };
  const metricColumns = () => input.tables.map(table => {
    const matches = tableHeaders(table).filter(([,text]) => bareHeader(normalize(text)) === metric);
    return matches.length === 1 ? matches[0][0] : undefined;
  });
  if (group && scopeOf(group) === group) return metricColumns();
  if (group) {
    const named = /^([\d一二两三]+)([\p{Script=Han}]+)$/u.exec(group);
    if (named && counts.has(named[1])) {
      const names = input.tables.map(t => {
        const rows = Object.entries(t.cells).filter(([key]) => /^A\d+$/.test(key) && key !== "A1");
        const labels = new Set(rows.map(([,value]) => value.trim()));
        if (rows.length === t.height - 1 && labels.size === 1) return [...labels][0];
      });
      if (names.every(name => name?.endsWith(named[2])) && new Set(names).size === count) return metricColumns();
    }
  }
  // The preceding sentence must identify the whole cohort and its row formula, followed by the total label.
  const rule = clauses.at(-2) || "", named = scopeOf(rule);
  if (!named || !rule.includes("=")) return false;
  const assignment = rule.slice(named.length).replace(/^(?:各自)?的?/,"");
  const request = last.replace(normalize(label),"@");
  if (!/^(?:最后|然后|并)?在(?:原有|已有)?@(?:后|处)(?:填入|填写|填|写入|写|补上)(?:合计(?:金额)?|总额)(?:和元|元|单位为?元)?$/.test(request)) return;
  const columns = input.tables.map(table => {
    const rules = [...columnRules(assignment,tableHeaders(table))];
    if (rules.length === 1 && rules[0][1]) return rules[0][0];
  });
  if (columns.every(Boolean)) return columns;
}

export function checkedProseTotal(edit, label, input, proposals, completeTables) {
  if (!/^(?:\d{4}年(?:度)?|本[年月期])?(?:合计(?:金额)?|总计|总额|总金额):$/u.test(normalize(label))) return edit;
  if (edit && !edit.calc && !/\d|\{\{value\}\}/.test(edit.new_text)) return edit;
  const refs = edit?.calc?.refs;
  const sourced = refs?.some(ref => typeof ref === "string");
  const whole = completeTables && wholeTotalColumns(input,label);
  if (edit?.old_text && !label.includes(edit.old_text)) return;
  if (edit?.old_text && edit.old_text !== label && !whole && !edit.calc) return edit;
  if (!edit && !whole) return;
  const text = edit?.new_text ?? (/元[。\s]*$/.test(input.before || "") ? "{{value}} 元" : "{{value}}");
  const prefix = text.match(/^[^:：\n]{1,48}[:：]/)?.[0];
  const next = {...edit,target:"pAfter",old_text:"",new_text:prefix && normalize(prefix) === normalize(label) ? text.slice(prefix.length) : text};
  const unit = edit?.calc?.unit || (/元[。\s]*$/.test(input.before || "") ? "元" : "");
  if (unit && next.new_text.trim() === "{{value}}") next.new_text = "{{value}} " + unit;
  if (edit?.calc && edit.calc.op !== "sum") return sourced ? next : undefined;
  if (!whole || sourced && refs.some(ref => typeof ref === "number")) {
    // Literal adjustments must come from the instruction (e.g. “另加 6 元运费”); a date or an ID is not an operand.
    const additions = new Set([...String(input.before || "").matchAll(/(?:加(?:上)?|[+＋])\s*(\d+(?:\.\d+)?)/g)].map(m => Number(m[1])));
    if (sourced && refs.every(ref => typeof ref === "string" || additions.has(ref))) return next;
    if (!whole) return;
  }
  const detail = completeTotalRefs(input.tables,proposals,whole);
  if (!detail?.length) return;
  if (sourced && refs.every(ref => typeof ref === "string")) {
    const expected = new Set(detail);
    try {
      if (refs.every(ref => [...referenceCells(ref)].every(cell => expected.delete(cell))) && !expected.size) return next;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return {...next,calc:{op:"sum",refs:detail,...(edit?.calc?.unit && {unit:edit.calc.unit})}};
}

function assignmentParts(sentence) {
  const text = normalize(sentence).replace(/^(?:(?:计算)?规则:)?(?:请)?(?:每行|各行|逐行|本行)?/, "");
  const direct = /^([^=,]+?)(?:=|等于)([^=,]+)(?:,.*)?$/.exec(text) ??
    /^([^,]+?)按(?:照)?([^,]+?)计算(?:,.*)?$/.exec(text);
  if (direct) return [direct[1], direct[2]];
  const forward = /^(?:将|用)([^,]+?),?(?:得到|得出)([^,]+)(?:,.*)?$/.exec(text);
  if (forward) return [forward[2], forward[1]];
}

// Apply explicit "keep existing" instructions to both local and model edits.
export function preservedTableTargets(input, targets, grid) {
  const locked = new Set();
  if (!input.documentLayout || !grid) return locked;
  for (const table of input.tables ?? (input.table ? [input.table] : [])) {
    const prefix = input.tables ? table.id + "." : "";
    const clauses = String(table.leadIn || "").slice(-1500).split(/[。；;，,\n]/).map(normalize);
    const keep = clauses.flatMap(clause => {
      const match = /^(?:请|并|且)*(?:保留|保持|不要修改|不修改)(?:(.+?)列(?:中|里|的)?)?(?:所有)?(?:已填(?:写)?(?:的)?|已有(?:的)?)(.+?)(?:不变)?$/.exec(clause);
      if (match) return [{column:match[1], scope:match[2]}];
      const blank = /^(?:请|并|且)*只(?:补全|填写|填|补)(?:空白|空)(.+?)$/.exec(clause);
      return blank ? [{scope:blank[1]}] : [];
    });
    if (!keep.length) continue;
    for (const {key} of targets) {
      const value = grid.cells[key];
      if (!key.startsWith(prefix) || !value?.trim()) continue;
      const header = normalize(grid.cells[key.replace(/\d+$/, "1")] || "");
      const names = [header, bareHeader(header)];
      if (keep.some(({column, scope}) => (!column || names.includes(column)) && (
        /^(?:内容|格|单元格)$/.test(scope) || (/^(?:数字|数值)$/.test(scope) && parseAmount(value)) ||
        names.includes(scope.replace(/(?:单元格|列|格)$/, ""))))) locked.add(key);
    }
  }
  return locked;
}

// Only verify a literal assignment between three named columns in this table's lead-in.
function columnRules(leadIn, headers) {
  const names = new Map(), rules = new Map();
  // Limits in a neighboring paragraph can qualify an otherwise simple equality.
  if (/(?:如果|若|当.+时|除外|例外|除非|仅当|否则|额外折扣|封顶|阶梯|四舍五入|取整|保留(?:\d+|[一二两三四])位|\b(?:unless|except|round(?:ed|ing)?)\b)/i.test(leadIn)) return rules;
  for (const [column, raw] of headers) {
    const header = normalize(raw);
    for (const name of new Set([header, bareHeader(header)])) {
      if (name) names.set(name, names.has(name) ? null : column);
    }
  }
  for (const sentence of leadIn.split(/[。；;\n]/)) {
    const assignment = assignmentParts(sentence);
    if (!assignment) continue;
    const [result, expression] = assignment;
    const target = names.get(result);
    if (!target) continue;
    const candidates = [];
    for (const [name, left] of names) {
      if (!left || !expression.startsWith(name)) continue;
      const remainder = expression.slice(name.length);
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

export function explicitRowCalculations(input, targets, grid, locked = preservedTableTargets(input, targets, grid)) {
  if (!input.documentLayout || !grid || !targets.length) return [];
  const proposals = [];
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
      if (locked.has(target) || !target.startsWith(prefix) || grid.cells[target] !== text) continue;
      const match = /^([A-Z]+)(\d+)$/.exec(target.slice(prefix.length));
      if (!match || !populated.has(match[2])) continue;
      const [, column, row] = match, rule = rules.get(column);
      if (!rule || isSubtotalLabel(grid.cells[prefix + "A" + row])) continue;
      const refs = [rule.left, rule.right].map(col => prefix + col + row);
      if (missingAmountInputs(grid, target, refs)) {
        proposals.push({target, missing:refs});
      } else {
        const old = parseAmount(text);
        if (text && !old && text !== "数据缺失") continue;
        const calc = {op:rule.op, refs, ...(old?.unit && {unit:old.unit})};
        try {
          const value = calculateCell(calc, grid, target, !!text);
          if (old?.value.eq(parseAmount(value)?.value)) continue;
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
