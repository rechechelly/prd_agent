import BigNumber from "bignumber.js";
import { cellAddress, tableCellLimit, tableTextLimit, tableCellTextLimit } from "../../shared/table-cells.mjs";

const address = /^([A-Z]{1,3})([1-9]\d{0,5})$/;
const number = /^([¥￥]?)([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)([%\p{L}/／]*)$/u;
const invalid = () => { throw new RangeError("表格引用或计算口径不明确"); };

export function calculationGrid(table, budget = { cells: tableCellLimit, chars: tableTextLimit }) {
  if (!table?.cells || typeof table.cells !== "object") return;
  const cells = Object.create(null);
  for (const [key, value] of Object.entries(table.cells)) {
    if (!budget.cells) break;
    if (!address.test(key) || typeof value !== "string" || value.length > Math.min(tableCellTextLimit, budget.chars)) continue;
    budget.cells--;
    budget.chars -= value.length;
    cells[key] = value;
  }
  return { height: Number(table.height), width: Number(table.width), cells };
}

export function parseAmount(text) {
  const match = number.exec(String(text).trim().replace(/\s+(?=[%\p{L}])/gu, ""));
  if (!match) return;
  const value = new BigNumber(match[2].replaceAll(",", ""));
  return { value, unit: match[3] || (match[1] ? "元" : "") };
}

function indices(key) {
  const match = address.exec(key);
  if (!match) invalid();
  let column = 0;
  for (const letter of match[1]) column = column * 26 + letter.charCodeAt(0) - 64;
  return [Number(match[2]), column];
}

// The model chooses operands. Only cell references, rectangular ranges and numeric constants are interpreted.
export function calculateCell(plan, grid, target, editExisting = false) {
  const targetKey = typeof target === "string" ? target :
    Number.isSafeInteger(target?.row) && Number.isSafeInteger(target?.column) && target.column > 0
      ? cellAddress(target.row, target.column) : "";
  const namespace = targetKey.includes(".") ? targetKey.split(".")[0] + "." : "";
  if (!grid || !address.test(targetKey.slice(namespace.length)) || !Object.hasOwn(grid.cells, targetKey) ||
      (!editExisting && grid.cells[targetKey] !== "")) invalid();
  return calculateReferences(plan, grid, namespace, editExisting ? undefined : targetKey);
}

function* referenceCells(ref, namespace) {
  if (typeof ref !== "string" || ref.length > 32) invalid();
  const parts = ref.split(":");
  if (parts.length > 2) invalid();
  const prefix = parts[0].includes(".") ? parts[0].split(".")[0] + "." : namespace;
  const local = part => indices(prefix && part.startsWith(prefix) ? part.slice(prefix.length) : part);
  const [r1,c1] = local(parts[0]), [r2,c2] = local(parts.at(-1));
  if (r2 < r1 || c2 < c1 || (r2-r1+1)*(c2-c1+1) > tableCellLimit) invalid();
  for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) yield prefix + cellAddress(r,c);
}

// Only explicit blanks or missing-data markers within the snapshot count as evidence.
export function missingAmountInputs(grid, target, refs, includeFilled = false) {
  if (!grid || !Object.hasOwn(grid.cells, target) || (!includeFilled && grid.cells[target] !== "") || !Array.isArray(refs) || !refs.length || refs.length > 128) return;
  const header = key => grid.cells[key.replace(/\d+$/, "1")]?.trim();
  if (!/(?:金额|合计|总计|小计|总额|总价|总成本|费用|支出|收入|应收|应付|实付|税额|差额|余额|amount|total|cost)/i.test(header(target) || "")) return;
  const missing = new Set(), namespace = target.includes(".") ? target.split(".")[0] + "." : "";
  let scanned = 0;
  for (const ref of refs) {
    if (typeof ref === "number") continue;
    for (const key of referenceCells(ref, namespace)) {
      if (++scanned > tableCellLimit || key === target || !Object.hasOwn(grid.cells,key)) return;
      if (/^(?:|[-—–]|未知|未填(?:写)?|待补充|数据缺失|N\/A)$/i.test(grid.cells[key].trim())) {
        if (missing.size < 4) missing.add(key + (header(key) ? "（" + header(key).slice(0, 40) + "）" : ""));
      }
    }
  }
  return missing.size ? target + " 缺少 " + [...missing].join("、") : undefined;
}

// Prose totals use the proposed values of the selected cells, after resolving their edits.
export function calculateReferences(plan, grid, namespace = "", excluded) {
  const { op, refs, unit = "" } = plan || {};
  if (!grid || !Array.isArray(refs) || !refs.length || refs.length > 128 ||
      typeof unit !== "string" || !/^[%\p{L}/／]{0,12}$/u.test(unit)) invalid();
  const used = new Set(), operands = [];
  function operand(text) {
    const amount = parseAmount(text);
    if (!amount) invalid();
    operands.push(amount);
  }
  for (const ref of refs) {
    if (typeof ref === "number" && Number.isFinite(ref)) { operand(ref); continue; }
    for (const key of referenceCells(ref, namespace)) {
      if (key === excluded || !Object.hasOwn(grid.cells,key) || (["sum","average"].includes(op) && used.has(key))) invalid();
      if (operands.length >= tableCellLimit) invalid();
      used.add(key);
      operand(grid.cells[key]);
    }
  }
  if (!used.size) invalid();
  const units = new Set(operands.map(o => o.unit).filter(Boolean));
  const additive = ["sum","difference","average","value"].includes(op);
  if (additive && (units.size > 1 || (unit && units.size && !units.has(unit)))) invalid();
  const values = operands.map(o => !additive && o.unit === "%" ? o.value.div(100) : o.value);
  let result = values[0];
  switch (op) {
    case "value": if (values.length !== 1) invalid(); break;
    case "sum": case "average":
      result = BigNumber.sum(...values);
      if (op === "average") result = result.div(values.length);
      break;
    case "difference": case "quotient":
      if (values.length !== 2) invalid();
      result = op === "difference" ? result.minus(values[1]) : result.div(values[1]);
      break;
    case "product": result = values.reduce((a,b) => a.times(b)); break;
    default: invalid();
  }
  if (!result.isFinite()) invalid();
  if (!additive && unit === "%") result = result.times(100);
  const suffix = unit || (additive ? [...units][0] : "");
  return result.decimalPlaces(8).toFixed() + (suffix ? (suffix === "%" ? "" : " ") + suffix : "");
}

// Recognize an explicit grand-total row only when every preceding detail is
// available and every intermediate subtotal reconciles with those details.
export function columnTotal(table, grid) {
  const target = table?.target;
  if (!grid || !Number.isInteger(target?.row) || target.row < 3 || target.row > tableCellLimit ||
      !Number.isInteger(target.column) || target.column < 2 || target.column > 18278) return;
  const {row, column} = target;
  const label = r => grid.cells["A" + r]?.trim();
  if (!/^(总结|总计|合计|总合计|总额)$/.test(label(row)) ||
      !/(合计|金额|成本|费用|数量|收入|支出|销量|总额)/.test(target.header) ||
      /平均|占比|单价|率|单位成本/.test(target.header)) return;
  if (grid.cells[cellAddress(row, column)] !== "") return;
  let total = new BigNumber(0), group = new BigNumber(0), unit = "", groupRows = 0;
  for (let r = 2; r < row; r++) {
    const heading = label(r);
    const key = cellAddress(r, column);
    if (!heading || !Object.hasOwn(grid.cells, key)) return null;
    const amount = parseAmount(grid.cells[key]);
    if (!amount || (unit && amount.unit && unit !== amount.unit)) return null;
    unit ||= amount.unit;
    if (/小计$|^(合计|总计|总合计|总结)$/.test(heading)) {
      if (!groupRows || !amount.value.eq(group)) return null;
      group = new BigNumber(0);
      groupRows = 0;
    } else {
      total = total.plus(amount.value);
      group = group.plus(amount.value);
      groupRows++;
    }
  }
  return total.toFixed() + (unit ? " " + unit : "");
}

// Confirm the horizontal monthly-sum rule against an existing example first.
export function monthlyTotals(table, grid, targets, limit) {
  if (!table?.target) return;
  const {row, column, header} = table.target;
  if (!Number.isInteger(column) || column < 3 || column > 13 || !Number.isInteger(row) || row < 3 ||
      !/^(合计|总计)$/.test(header) || targets[0]?.key !== cellAddress(row,column)) return;
  const months = new Set();
  for (let c = 1; c < column; c++) {
    const m = /^(0?[1-9]|1[0-2])月$/.exec(grid.cells[cellAddress(1,c)] || "");
    if (!m || months.has(+m[1])) return;
    months.add(+m[1]);
  }
  const sum = (r, existing) => calculateCell({op:"sum",refs:[cellAddress(r,1) + ":" + cellAddress(r,column-1)]},
    grid, cellAddress(r,column), existing);
  try {
    const example = parseAmount(grid.cells[cellAddress(row-1,column)]);
    const computed = parseAmount(sum(row-1,true));
    if (!example || !computed || !example.value.eq(computed.value) || example.unit !== computed.unit) return;
    const changes = [];
    const writable = new Set(targets.map(t => t.key));
    for (let r = row; changes.length < limit; r++) {
      const target = cellAddress(r,column);
      if (!writable.has(target) || grid.cells[target] !== "") break;
      try { changes.push({target, old_text:"", new_text:sum(r,false)}); }
      catch { break; }
    }
    return changes.length ? changes : undefined;
  } catch { return; }
}
