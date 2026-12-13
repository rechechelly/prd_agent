import BigNumber from "bignumber.js";
import XLSX from "xlsx";
import { coordinate, workbookCellDetails } from "../../shared/workbook-formulas.mjs";
import { WORKBOOK_LIMITS, workbookRange, workbookSheet } from "../../shared/workbook.mjs";

const periods = { month: "月份", quarter: "季度", year: "年份" };
const comparisons = {
  eq: n => n === 0, ne: n => n !== 0, gt: n => n > 0,
  gte: n => n >= 0, lt: n => n < 0, lte: n => n <= 0,
};
const blank = v => v == null || (typeof v === "string" && !v.trim());
const zero = new BigNumber(0);
const one = new BigNumber(1);

function list(value, label, max, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    throw Error(label + "需包含 " + min + "–" + max + " 项");
  return value;
}

function decimal(value, at) {
  if (typeof value === "number" && Number.isFinite(value)) return new BigNumber(value);
  if (typeof value === "string") {
    const text = value.trim();
    if (text.length <= 128 && /^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,3})?$/i.test(text))
      return new BigNumber(text.replaceAll(",", ""));
  }
  throw Error(at + " 需要有效数值");
}

function dateKey(value, date1904, at) {
  if (typeof value === "number") {
    const date = XLSX.SSF.parse_date_code(value, { date1904 });
    if (date && date.d > 0) return date.y * 10000 + date.m * 100 + date.d;
  } else if (typeof value === "string") {
    const m = /^(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?|月)?$/.exec(value.trim());
    if (m) {
      const y = Number(m[1]), month = Number(m[2]), d = Number(m[3] ?? 1);
      const dt = new Date(Date.UTC(y, month - 1, d));
      if (dt.getUTCFullYear() === y && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === d)
        return y * 10000 + month * 100 + d;
    }
  }
  throw Error(at + " 需要 Excel 日期或 YYYY-MM-DD 日期文本");
}

const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;
const compareKeys = (a, b) => compare(typeof a, typeof b) || compare(a, b);
function periodValue(key, period) {
  const year = Math.floor(key / 10000), month = Math.floor(key / 100) % 100;
  if (period === "year") return String(year);
  if (period === "quarter") return year + "-Q" + Math.ceil(month / 3);
  return year + "-" + String(month).padStart(2, "0");
}

function predicate({ column, op, value }, checkColumn, uses1904) {
  const col = checkColumn(column), date1904 = uses1904(col);
  if (!Object.hasOwn(comparisons, op)) throw Error("未知筛选条件 " + op);
  if (value === null && !["eq", "ne"].includes(op)) throw Error("空值只支持 eq、ne");
  if (value !== null && !["string", "number", "boolean"].includes(typeof value)) throw Error("筛选值无效");
  const asDate = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const expected = asDate ? dateKey(value, date1904, col) : typeof value === "number" ? decimal(value, col) : value;
  return (read, row) => {
    const v = read(col);
    if (value === null) return op === "eq" ? blank(v) : !blank(v);
    if (blank(v)) return false;
    const at = col + row;
    if (asDate) return comparisons[op](compare(dateKey(v, date1904, at), expected));
    if (typeof value === "number") return comparisons[op](decimal(v, at).comparedTo(expected));
    if (typeof v !== typeof value) return op === "ne";
    return comparisons[op](compare(v, expected));
  };
}

function accumulate(state, op, v) {
  state.count++;
  if (op === "count") return;
  if (op === "sum" || op === "avg") state.value = (state.value ?? zero).plus(v);
  else if (!state.value || (op === "min" ? v.lt(state.value) : v.gt(state.value))) state.value = v;
}

// Keep quotients exact when a later indicator uses an average or ratio as an operand.
function fraction(n, d = one) {
  if (d.isZero()) return null;
  if (n.isZero()) return { n: zero, d: one };
  if ([n, d].some(v => !v.isFinite() || Math.abs(v.e) > 4000 || v.precision() > 4000))
    throw Error("派生指标精度超出范围，请简化计算");
  return d.isNegative() ? { n: n.negated(), d: d.negated() } : { n, d };
}

function rounded(value, decimals) {
  if (value === null) return null;
  const { n, d } = value;
  if (d.eq(one)) return n.decimalPlaces(decimals, BigNumber.ROUND_HALF_UP);
  const numerator = n.abs().shiftedBy(decimals).times(2).plus(d);
  const result = numerator.dividedToIntegerBy(d.times(2)).shiftedBy(-decimals);
  return n.isNegative() ? result.negated() : result;
}

function rawMetric(state, op) {
  if (op === "count") return fraction(new BigNumber(state.count));
  if (!state.count) return null;
  return fraction(state.value, op === "avg" ? new BigNumber(state.count) : one);
}

function calculationSteps(definitions, names) {
  function operand(v) {
    if (typeof v === "number" && Number.isFinite(v)) {
      const constant = fraction(new BigNumber(v));
      return () => constant;
    }
    const index = names.indexOf(v);
    if (index < 0) throw Error("计算只能引用前面已定义的指标或有限数值：" + v);
    return values => values[index];
  }
  return list(definitions, "calculated", 12).map(({ name, op, left, right, percent }) => {
    if (typeof name !== "string" || !name.trim() || name.length > 100) throw Error("派生指标请提供简短的名称");
    name = name.trim();
    if (names.includes(name)) throw Error("指标名称重复：" + name);
    if (!["add", "subtract", "multiply", "divide"].includes(op)) throw Error("未知派生运算 " + op);
    if (percent !== undefined && (typeof percent !== "boolean" || (percent && op !== "divide")))
      throw Error("仅 divide 可以使用 percent:true");
    const readLeft = operand(left), readRight = operand(right);
    names.push(name);
    return values => {
      const a = readLeft(values), b = readRight(values);
      if (!a || !b) return null;
      if (op === "multiply") return fraction(a.n.times(b.n), a.d.times(b.d));
      if (op === "divide") return fraction(a.n.times(b.d).times(percent ? 100 : 1), a.d.times(b.n));
      const x = a.n.times(b.d), y = b.n.times(a.d);
      return fraction(op === "add" ? x.plus(y) : x.minus(y), a.d.times(b.d));
    };
  });
}

function jsonNumber(value) {
  if (value === null) return null;
  const n = value.toNumber();
  return Number.isFinite(n) && value.eq(String(n)) ? n : value.toString();
}

function compareGroups(a, b) {
  for (let i = 0; i < a.keys.length; i++) {
    const order = compareKeys(a.keys[i], b.keys[i]);
    if (order) return order;
  }
  return 0;
}

function rankGroups(groups, index, metric, limit, decimals, rounding) {
  const groupAmounts = [];
  let total = metric.op === "count" ? zero : null;
  for (const group of groups) {
    const state = group.states[index];
    let amount = metric.op === "count" ? new BigNumber(state.count) : state.value;
    if (amount === null) continue;
    if (rounding === "group") amount = amount.decimalPlaces(decimals, BigNumber.ROUND_HALF_UP);
    groupAmounts.push({ group, amount });
    total = (total ?? zero).plus(amount);
  }
  groupAmounts.sort((a, b) => b.amount.comparedTo(a.amount) || compareGroups(a.group, b.group));
  const selected = groupAmounts.slice(0, limit);
  const display = n => jsonNumber(n === null ? null : n.decimalPlaces(decimals, BigNumber.ROUND_HALF_UP));
  const share = n => total === null || n === null ? null : jsonNumber(rounded(fraction(n.times(100), total), decimals));
  let running = zero;
  const cumulative = selected.map(({ amount }) => {
    running = running.plus(amount);
    return { subtotal: display(running), share_percent: share(running) };
  });
  const last = cumulative.at(-1) ?? { subtotal: display(total), share_percent: null };
  return {
    groups: selected.map(g => g.group),
    top: {
      metric: metric.name, group_count: groupAmounts.length, ...last, total: display(total),
      row_share_percent: selected.map(g => share(g.amount)), cumulative,
    },
  };
}

function pivotResult(groups, columns, pivotIndex, metric, decimals, rounding, maxResultCells) {
  const rowIndex = 1 - pivotIndex, rows = new Map(), columnTotals = new Map();
  const add = (a, b) => b === null ? a : (a ?? zero).plus(b);
  const display = n => jsonNumber(n?.decimalPlaces(decimals, BigNumber.ROUND_HALF_UP) ?? null);
  let grand = metric.op === "count" ? zero : null;
  for (const group of groups) {
    const rowKey = group.keys[rowIndex], columnKey = group.keys[pivotIndex];
    if (!rows.has(rowKey)) rows.set(rowKey, { cells: new Map(), total: null, count: 0 });
    const row = rows.get(rowKey), state = group.states[0];
    const raw = metric.op === "count" ? new BigNumber(state.count) : state.value;
    const shown = raw?.decimalPlaces(decimals, BigNumber.ROUND_HALF_UP) ?? null;
    // Final rounds the subtotal once; group rounds each occupied intersection before accumulation.
    const amount = rounding === "group" ? shown : raw;
    row.cells.set(columnKey, jsonNumber(shown));
    row.count += group.count;
    row.total = add(row.total, amount);
    columnTotals.set(columnKey, add(columnTotals.get(columnKey) ?? null, amount));
    grand = add(grand, amount);
  }
  // Check the dense output including its margins, even for sparse source intersections.
  const width = columnTotals.size + 2, height = rows.size + 2;
  if (width > WORKBOOK_LIMITS.columns || width * height > maxResultCells)
    throw Error(`透视表展开为 ${height} 行 × ${width} 列，超过输出预算，请筛选行列维度或改用分组汇总。`);
  const keys = [...columnTotals.keys()].sort(compareKeys);
  const ordered = [...rows].sort(([a], [b]) => compareKeys(a, b));
  return {
    columns: [columns[rowIndex], ...keys, "合计"],
    rows: ordered.map(([key, row]) => [key, ...keys.map(k => row.cells.get(k) ?? null), display(row.total)]),
    row_counts: ordered.map(([, row]) => row.count),
    footer: ["合计", ...keys.map(k => display(columnTotals.get(k))), display(grand)],
    totals: { [metric.name]: display(grand) },
  };
}

export function queryCellReader(book) {
  const describe = workbookCellDetails(book);
  return (tab, address) => {
    const cell = describe(tab.id, address);
    if (cell.error) throw Error(tab.name + "!" + address + " 公式错误：" + cell.error);
    return cell.value;
  };
}

export function queryWorkbook(book, selector, range, query, pivotColumn, lookup,
  { maxResultCells = WORKBOOK_LIMITS.batchCells, readCell = queryCellReader(book) } = {}) {
  if (!query || typeof query !== "object" || !range) throw Error("请提供 query 和含首行表头的 range");
  const sheet = typeof selector === "string" ? workbookSheet(book, selector) : selector;
  const box = workbookRange(range), date1904 = !!book.date1904;
  function column(label) {
    if (typeof label !== "string" || !/^(?:lookup\.)?[A-Z]{1,3}$/i.test(label))
      throw Error("主表列用 A、B 等字母，关联表列用 lookup.A、lookup.B。");
    const joined = label.includes("."), col = label.split(".").at(-1).toUpperCase();
    const bounds = joined ? lookup?.box : box;
    if (!bounds) throw Error("使用 lookup 列需要先指定 query.lookup。");
    const index = coordinate(col + "1").column;
    if (index < bounds.left || index > bounds.right)
      throw Error(label + " 列不在其来源范围内；主表与关联表分别使用原始列号，关联表列加 lookup. 前缀。");
    return joined ? "lookup." + col : col;
  }
  const uses1904 = col => col.startsWith("lookup.") ? lookup.date1904 : date1904;
  const conditions = (rules, min = 0) => list(rules, "where", 16, min).map(rule => predicate(rule, column, uses1904));
  const where = conditions(query.where ?? []);
  const dims = list(query.group_by ?? [], "group_by", 4).map(d => {
    if (d.period !== undefined && !Object.hasOwn(periods, d.period)) throw Error("日期分组仅支持 month、quarter、year");
    return { col: column(d.column), period: d.period };
  });
  const metrics = list(query.metrics, "metrics", 12, 1).map(m => {
    if (typeof m.name !== "string" || !m.name.trim() || m.name.length > 100) throw Error("指标请提供简短的名称");
    if (!["sum", "count", "avg", "min", "max"].includes(m.op)) throw Error("未知指标操作 " + m.op);
    const col = column(m.column);
    const adjustments = list(m.adjustments ?? [], "adjustments", 8).map(a => ({
      tests: conditions(a.where, 1), factor: decimal(a.multiply, "multiply"),
    }));
    const factorColumn = m.multiply_by === undefined ? null : column(m.multiply_by);
    if (m.op === "count" && (adjustments.length || factorColumn)) throw Error("count 不支持金额系数");
    return { name: m.name.trim(), op: m.op, col, adjustments, factorColumn };
  });
  const names = metrics.map(m => m.name);
  if (new Set(names).size !== names.length) throw Error("指标名称重复");
  const steps = calculationSteps(query.calculated ?? [], names);
  let rankIndex;
  if (query.top !== undefined) {
    const top = query.top;
    if (!dims.length || !top || !Number.isInteger(top.limit) || top.limit < 1 || top.limit > 1000)
      throw Error("排名需要 group_by 和 top:{metric,limit}，limit 取 1–1000 的整数");
    rankIndex = metrics.findIndex(m => m.name === top.metric && ["sum", "count"].includes(m.op));
    if (rankIndex < 0) throw Error("top.metric 请使用 metrics 中已定义的 sum 或 count 指标名");
    if (pivotColumn !== undefined) throw Error("排名查询与 pivot_column 不能同时使用");
  }
  let pivotIndex;
  if (pivotColumn !== undefined) {
    const col = column(pivotColumn);
    pivotIndex = dims.findIndex(d => d.col === col);
    if (dims.length !== 2 || dims[0].col === dims[1].col || pivotIndex < 0 ||
        metrics.length !== 1 || !["sum", "count"].includes(metrics[0].op) || steps.length)
      throw Error("透视表需要按两个不同列分组，pivot_column 取其中一列；仅支持一个 sum 或 count 指标，不支持派生指标");
  }
  const decimals = query.decimals ?? 2, rounding = query.rounding ?? "final";
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) throw Error("decimals 应为 0–12 的整数");
  if (!["group", "final"].includes(rounding)) throw Error("rounding 仅支持 group 或 final");
  const at = (col,row) => col.startsWith("lookup.") ? lookup.value(col.slice(7),row) : readCell(sheet,col+row);
  const columns = [
    ...dims.map(d => (at(d.col,box.top) || d.col) + (d.period ? "（" + periods[d.period] + "）" : "")),
    ...names,
  ];
  const sourceRows = new Set(), statuses = new Map();
  for (const address in sheet.cells) {
    const cell = sheet.cells[address];
    if (!cell.formula && blank(cell.value)) continue;
    const { row, column } = coordinate(address);
    if (column < box.left || column > box.right) continue;
    if (row > box.top && row <= box.bottom) sourceRows.add(row);
    if (row === box.top && statuses.size < 3 && typeof cell.value === "string" && /(?:状态|status)$/i.test(cell.value.trim())) {
      const key = address.replace(/\d+$/, "");
      if (!dims.some(d => d.col === key) && !query.where?.some(rule => rule.column.toUpperCase() === key))
        statuses.set(key, new Set());
    }
  }
  const states = () => metrics.map(() => ({ value: null, count: 0 }));
  const totals = states(), groups = new Map();
  // Bound retained keys and metric accumulators independently of the requested output size.
  const maxGroups = Math.floor(WORKBOOK_LIMITS.batchCells / (dims.length + metrics.length));
  let matched = 0, skippedGroups = 0;
  for (const row of sourceRows) {
    const read = col => at(col, row);
    if (!where.every(test => test(read, row))) continue;
    lookup?.match(row);
    const keys = dims.map(({col, period}) => {
      const v = read(col);
      if (blank(v)) return null;
      if (typeof v === "string" && v.length > 512) throw Error(col + row + " 分组文本过长，请缩小分组范围");
      return period ? periodValue(dateKey(v, uses1904(col), col + row), period) : v;
    });
    if (keys.includes(null)) { skippedGroups++; continue; }
    const key = keys.length === 1 ? keys[0] : JSON.stringify(keys);
    let group = groups.get(key);
    if (!group) {
      if (groups.size >= maxGroups) throw Error(`按当前维度和指标最多可统计 ${maxGroups} 个分组，请缩小范围或减少维度、指标。`);
      group = { keys, states: states(), count: 0 };
      groups.set(key, group);
    }
    group.count++;
    matched++;
    for (const [key, samples] of statuses) {
      if (samples.size >= 4) continue;
      const value = sheet.cells[key + row]?.value;
      if (!blank(value)) samples.add(String(value).slice(0, 40));
    }
    metrics.forEach((m, i) => {
      const raw = read(m.col);
      if (blank(raw)) return;
      let v = m.op === "count" ? zero : decimal(raw, m.col + row);
      if (m.factorColumn) v = v.times(decimal(read(m.factorColumn), m.factorColumn + row));
      for (const a of m.adjustments) if (a.tests.every(test => test(read, row))) v = v.times(a.factor);
      accumulate(group.states[i], m.op, v);
      accumulate(totals[i], m.op, v);
    });
  }
  const counts = { matched_rows: matched, ...(skippedGroups && { skipped_group_rows: skippedGroups }) };
  for (const [key, samples] of statuses) {
    if (samples.size > 1) (counts.warnings ??= []).push(
      key + " 列未筛选，结果混合了多种状态（如 " + [...samples].join("、") + "）。有状态要求时请在每个查询的 where 明确指定。");
  }
  if (pivotIndex !== undefined)
    return { ...pivotResult(groups.values(), columns, pivotIndex, metrics[0], decimals, rounding, maxResultCells), ...counts };
  const ranked = rankIndex === undefined ? null :
    rankGroups(groups.values(), rankIndex, metrics[rankIndex], query.top.limit, decimals, rounding);
  if (((ranked?.groups.length ?? groups.size) + 2) * columns.length > maxResultCells)
    throw Error("分组结果超出输出预算，请使用 top 读取排名、减少指标或用 where 缩小范围。");
  const ordered = ranked?.groups ?? [...groups.values()].sort(compareGroups);
  const roundedSums = metrics.map(() => zero);
  const sumGroups = rounding === "group" && dims.length > 0;
  if (sumGroups) {
    for (const group of groups.values()) metrics.forEach((m, i) => {
      const amount = group.states[i].value;
      if (m.op === "sum" && amount !== null)
        roundedSums[i] = roundedSums[i].plus(amount.decimalPlaces(decimals, BigNumber.ROUND_HALF_UP));
    });
  }
  function results(states, isTotal) {
    const values = metrics.map((m, i) =>
      isTotal && sumGroups && m.op === "sum" && states[i].count
        ? fraction(roundedSums[i]) : rawMetric(states[i], m.op));
    for (const step of steps) values.push(matched ? step(values) : null);
    return values.map(v => rounded(v, decimals));
  }
  const rows = ordered.map(g => [...g.keys, ...results(g.states, false).map(jsonNumber)]);
  const grand = results(totals, true);
  return {
    columns, rows, row_counts: ordered.map(g => g.count),
    ...(ranked && {top: ranked.top}), ...counts,
    totals: Object.fromEntries(names.map((name, i) => [name, jsonNumber(grand[i])])),
  };
}
