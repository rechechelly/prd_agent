import { cellAddress, cellIndices } from "./table-cells.mjs";

export const MAX_ROWS = 1048576,
  MAX_COLS = 16384;
export function coordinate(address) {
  const { row, column } = cellIndices(String(address).replaceAll("$", "").toUpperCase());
  if (row >= MAX_ROWS || column >= MAX_COLS) throw RangeError("单元格超出工作表范围");
  return { row: row + 1, column: column + 1 };
}

// Keep text literals and quoted sheet names intact when moving a formula.
const reference =
  /(?:(?:'((?:[^']|'')+)'|([\p{L}_][\p{L}\p{N}_.]*))!)?(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)(?![\p{L}\p{N}_.(])/iuy;
const literal = /"(?:[^"]|"")*"/y;
const rangeSeparator = /\s*:\s*/y;
const qualifier = (name) =>
  /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) ? name + "!" : "'" + name.replaceAll("'", "''") + "'!";
const sameName = (left, right) => left?.toLowerCase() === right?.toLowerCase();
const within = (r, c) => r > 0 && r <= MAX_ROWS && c > 0 && c <= MAX_COLS;
function refAt(source, index) {
  reference.lastIndex = index;
  const m = reference.exec(source);
  if (!m) return;
  const label = m[4].toUpperCase(),
    r = Number(m[6]),
    c = cellIndices(label + "1").column + 1;
  if (!within(r, c)) return;
  return {
    end: reference.lastIndex,
    sheet: m[1]?.replaceAll("''", "'") ?? m[2],
    row: r,
    col: c,
    lockRow: !!m[5],
    lockCol: !!m[3],
  };
}
function printRef(ref) {
  if (!within(ref.row, ref.col)) return "#REF!";
  return (
    (ref.sheet ? qualifier(ref.sheet) : "") +
    (ref.lockCol ? "$" : "") +
    cellAddress(1, ref.col).slice(0, -1) +
    (ref.lockRow ? "$" : "") +
    ref.row
  );
}
function rewrite(formula, adjust) {
  let out = "",
    i = 0;
  while (i < formula.length) {
    literal.lastIndex = i;
    const text = literal.exec(formula);
    if (text) {
      out += text[0];
      i = literal.lastIndex;
      continue;
    }
    const ref = (i === 0 || !/[\p{L}\p{N}_.]/u.test(formula[i - 1])) && refAt(formula, i);
    if (!ref) {
      out += formula[i++];
      continue;
    }
    rangeSeparator.lastIndex = ref.end;
    const end = rangeSeparator.test(formula) && refAt(formula, rangeSeparator.lastIndex);
    const part = formula.slice(i, end ? end.end : ref.end);
    out += adjust(ref, end, part);
    i = end ? end.end : ref.end;
  }
  return out;
}
export function translateFormula(formula, rows, columns) {
  const move = (r) =>
    printRef({ ...r, row: r.row + (r.lockRow ? 0 : rows), col: r.col + (r.lockCol ? 0 : columns) });
  return rewrite(formula, (a, b) => joinReferences(move(a), b && move(b)));
}

function joinReferences(first, last) {
  if (first === "#REF!" || last === "#REF!") return "#REF!";
  return last ? first + ":" + last : first;
}

// A structural delete shrinks an intersecting range; a deleted single reference becomes #REF!.
export function moveInterval(a, b, at, count, insert) {
  const low = Math.min(a, b),
    high = Math.max(a, b);
  let first, last;
  if (insert) {
    first = low < at ? low : low + count;
    last = high < at ? high : high + count;
  } else {
    if (low >= at && high < at + count) return null;
    first = low < at ? low : Math.max(low - count, at);
    last = high < at ? high : Math.max(at - 1, high - count);
  }
  return a <= b ? [first, last] : [last, first];
}
export function restructureFormula(formula, owner, target, op) {
  return rewrite(formula, (a, b, original) => {
    const first = sameName(a.sheet || owner, target);
    const last = b && sameName(b.sheet || a.sheet || owner, target);
    if (!first && !last) return original;
    if (op.op === "rename_sheet") {
      if (a.sheet && first) a.sheet = op.name;
      if (b?.sheet && last) b.sheet = op.name;
    } else if (op.op === "delete_sheet") return "#REF!";
    else {
      const dimension = op.op.endsWith("_rows") ? "row" : "col";
      const move = (x, y) => moveInterval(x, y, op.at, op.count ?? 1, op.op.startsWith("insert_"));
      if (first && last) {
        const interval = move(a[dimension], b[dimension]);
        if (!interval) return "#REF!";
        [a[dimension], b[dimension]] = interval;
      } else {
        const changed = first ? a : b;
        const interval = move(changed[dimension], changed[dimension]);
        if (!interval) return "#REF!";
        changed[dimension] = interval[0];
      }
    }
    return joinReferences(printRef(a), b && printRef(b));
  });
}

class FormulaError extends Error {}
const fail = (code) => {
  throw new FormulaError(code);
};
const precedence = {
  "=": 1,
  "<>": 1,
  "<": 1,
  ">": 1,
  "<=": 1,
  ">=": 1,
  "&": 2,
  "+": 3,
  "-": 3,
  "*": 4,
  "/": 4,
  "^": 5,
};
const token =
  /\s+|"(?:[^"]|"")*"|#(?:REF!|DIV\/0!|VALUE!|NAME\?|NUM!|N\/A|CYCLE!)|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[\p{L}_][\p{L}\p{N}_.]*|<>|<=|>=|[=<>+*/^&%():,;-]/iuy;
function parseFormula(source) {
  if (source.length > 8192) fail("#NUM!");
  let i = 1,
    t;
  function next() {
    while (i < source.length) {
      const ref = refAt(source, i);
      if (ref) {
        i = ref.end;
        return (t = { ref });
      }
      token.lastIndex = i;
      const m = token.exec(source);
      if (!m) fail("#VALUE!");
      i = token.lastIndex;
      if (!/^\s/.test(m[0])) return (t = m[0]);
    }
    t = null;
  }
  function take(expected) {
    if (t !== expected) fail("#VALUE!");
    next();
  }
  function atom() {
    const v = t;
    next();
    if (v === null) fail("#VALUE!");
    if (v === "(") {
      const n = expr();
      take(")");
      return n;
    }
    if (v === "+" || v === "-") return { op: "unary" + v, arg: atom() };
    if (v.ref) {
      if (t !== ":") return v;
      next();
      if (!t?.ref) fail("#REF!");
      const end = t.ref;
      next();
      return { start: v.ref, end };
    }
    if (/^"/.test(v)) return { value: v.slice(1, -1).replaceAll('""', '"') };
    if (/^#/.test(v)) return { error: v.toUpperCase() };
    if (/^[.\d]/.test(v)) return { value: Number(v) };
    const name = v.toUpperCase();
    if (name === "TRUE" || name === "FALSE") return { value: name === "TRUE" };
    if (t !== "(") fail("#NAME?");
    next();
    const args = [];
    if (t !== ")") {
      args.push(expr());
      while (t === "," || t === ";") {
        next();
        args.push(expr());
      }
    }
    take(")");
    return { name, args };
  }
  function expr(min = 1) {
    let a = atom();
    while (t === "%") {
      next();
      a = { op: "%", arg: a };
    }
    while (typeof t === "string" && Object.hasOwn(precedence, t) && precedence[t] >= min) {
      const op = t;
      next();
      a = { op, a, b: expr(precedence[op] + 1) };
    }
    return a;
  }
  next();
  const tree = expr();
  if (t !== null) fail("#VALUE!");
  return tree;
}
const finite = (n) => (Number.isFinite(n) ? n : fail("#NUM!"));
function scalar(x) {
  return Array.isArray(x) ? x[0] : x;
}
function number(x) {
  const v = scalar(x);
  if (v === null || v === "") return 0;
  return Number.isFinite(Number(v)) ? Number(v) : fail("#VALUE!");
}
const stringify = (x) => String(scalar(x) ?? "");
function binary(op, a, b) {
  if (op === "&") return stringify(a) + stringify(b);
  if (precedence[op] === 1) {
    const comparable = (x) => {
      const s = scalar(x);
      return typeof s === "string" ? s.toLowerCase() : (s ?? 0);
    };
    const left = comparable(a),
      right = comparable(b);
    switch (op) {
      case "=":
        return left === right;
      case "<>":
        return left !== right;
      case "<":
        return left < right;
      case ">":
        return left > right;
      case "<=":
        return left <= right;
      case ">=":
        return left >= right;
    }
  }
  const x = number(a),
    y = number(b);
  switch (op) {
    case "+":
      return finite(x + y);
    case "-":
      return finite(x - y);
    case "*":
      return finite(x * y);
    case "/":
      return y === 0 ? fail("#DIV/0!") : finite(x / y);
    case "^":
      return finite(x ** y);
  }
}
function calculate(node, sheet, read, resolve) {
  const calc = (n) => calculate(n, sheet, read, resolve);
  if (Object.hasOwn(node, "value")) return node.value;
  if (node.error) fail(node.error);
  function source(name) {
    return name ? (resolve(name) ?? fail("#REF!")) : sheet;
  }
  if (node.ref) return read(source(node.ref.sheet), cellAddress(node.ref.row, node.ref.col));
  if (node.start) {
    const a = node.start,
      b = node.end,
      target = source(a.sheet);
    if (b.sheet && source(b.sheet) !== target) fail("#REF!");
    const r1 = Math.min(a.row, b.row),
      r2 = Math.max(a.row, b.row),
      c1 = Math.min(a.col, b.col),
      c2 = Math.max(a.col, b.col);
    if ((r2 - r1 + 1) * (c2 - c1 + 1) > 100000) fail("#NUM!");
    const values = [];
    for (let r = r1; r <= r2; r++)
      for (let c = c1; c <= c2; c++) values.push(read(target, cellAddress(r, c)));
    return values;
  }
  if (node.arg) {
    const v = number(calc(node.arg));
    return node.op === "%" ? v / 100 : node.op === "unary-" ? -v : v;
  }
  if (node.op) return binary(node.op, calc(node.a), calc(node.b));
  const { name, args } = node;
  if (name === "IF") {
    if (args.length < 2 || args.length > 3) fail("#VALUE!");
    const branch = scalar(calc(args[0])) ? args[1] : args[2];
    return branch ? calc(branch) : false;
  }
  if (name === "IFERROR") {
    if (args.length !== 2) fail("#VALUE!");
    try {
      return calc(args[0]);
    } catch (e) {
      if (!(e instanceof FormulaError) || e.message === "#CYCLE!") throw e;
      return calc(args[1]);
    }
  }
  const values = args.map(calc),
    flat = values.flat(),
    nums = flat.filter((n) => typeof n === "number");
  switch (name) {
    case "SUM":
      return finite(nums.reduce((a, b) => a + b, 0));
    case "PRODUCT":
      return nums.length ? finite(nums.reduce((a, b) => a * b, 1)) : 0;
    case "AVERAGE":
      return nums.length ? finite(nums.reduce((a, b) => a + b, 0) / nums.length) : fail("#DIV/0!");
    case "MIN":
      return nums.length ? nums.reduce((a, b) => Math.min(a, b)) : 0;
    case "MAX":
      return nums.length ? nums.reduce((a, b) => Math.max(a, b)) : 0;
    case "COUNT":
      return nums.length;
    case "COUNTA":
      return flat.filter((x) => x !== null).length;
    case "ABS":
      return Math.abs(number(values[0]));
    case "ROUND": {
      const x = number(values[0]),
        pow = 10 ** Math.trunc(number(values[1]));
      return finite((Math.sign(x) * Math.round(Math.abs(x) * pow)) / pow);
    }
    case "AND":
      return flat.every(Boolean);
    case "OR":
      return flat.some(Boolean);
    case "NOT":
      return !scalar(values[0]);
    default:
      fail("#NAME?");
  }
}
export function workbookValues(workbook) {
  const names = new Map(workbook.sheets.map((s) => [s.name.toLowerCase(), s]));
  const ids = new Map(workbook.sheets.map((s) => [s.id, s]));
  const memo = new Map(),
    active = new Set(),
    trees = new Map();
  function read(sheet, address) {
    const cell = sheet.cells[address];
    if (!cell) return null;
    if (cell.excelError) fail(String(cell.value));
    if (!cell.formula) return cell.value ?? null;
    const key = sheet.id + "\0" + address;
    if (memo.has(key)) {
      const v = memo.get(key);
      if (v instanceof FormulaError) throw v;
      return v;
    }
    if (active.has(key)) fail("#CYCLE!");
    active.add(key);
    try {
      if (!trees.has(cell.formula)) trees.set(cell.formula, parseFormula(cell.formula));
      const value =
        scalar(calculate(trees.get(cell.formula), sheet, read, (name) => names.get(name.toLowerCase()))) ?? 0;
      memo.set(key, value);
      return value;
    } catch (e) {
      const err = e instanceof FormulaError ? e : new FormulaError("#NUM!");
      memo.set(key, err);
      throw err;
    } finally {
      active.delete(key);
    }
  }
  return function value(sheetId, address) {
    const sheet = ids.get(sheetId) ?? names.get(String(sheetId).toLowerCase());
    if (!sheet) return "#REF!";
    try {
      return read(sheet, String(address).toUpperCase()) ?? "";
    } catch (e) {
      if (e instanceof FormulaError) return e.message;
      throw e;
    }
  };
}
