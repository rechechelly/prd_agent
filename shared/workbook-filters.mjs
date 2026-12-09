export const filterModes = ["contains", "equals", "starts", "ends"];

export function filterHeaderRow(sheet) {
  return sheet.filterHeaderRow ?? (Object.keys(sheet.filters || {}).length ? 1 : 0);
}

export function validFilter(rule, maxRows) {
  if (["string", "number", "boolean"].includes(typeof rule)) return true;
  return (
    rule &&
    typeof rule === "object" &&
    !Array.isArray(rule) &&
    (rule.query == null || typeof rule.query === "string") &&
    (rule.mode == null || filterModes.includes(rule.mode)) &&
    (rule.values == null || (Array.isArray(rule.values) && rule.values.every((v) => typeof v === "string"))) &&
    (rule.exclude == null || typeof rule.exclude === "boolean") &&
    (rule.color == null || typeof rule.color === "string") &&
    (rule.hiddenRows == null || (Array.isArray(rule.hiddenRows) &&
      rule.hiddenRows.every(row => Number.isSafeInteger(row) && row >= 1 && row <= maxRows)))
  );
}

export function keywordMatch(query = "", mode = "contains") {
  const terms = query
    .split(/[+＋]/)
    .map((t) => t.trim().toLocaleLowerCase())
    .filter(Boolean);
  const test = {
    equals: (a, b) => a === b,
    starts: (a, b) => a.startsWith(b),
    ends: (a, b) => a.endsWith(b),
    contains: (a, b) => a.includes(b),
  }[mode];
  return (value) => {
    const text = value.toLocaleLowerCase();
    return !terms.length || terms.some((t) => test(text, t));
  };
}

export function rowFilter(sheet, filters, value, display) {
  const rules = Object.entries(filters).map(([col, rule]) => {
    if (typeof rule !== "object") return [col, (key) => String(value(sheet.id, key) ?? "") === String(rule)];
    if (rule.hiddenRows) {
      const hidden = new Set(rule.hiddenRows);
      return [col, (_key, row) => !hidden.has(row + 1)];
    }
    const matches = keywordMatch(rule.query, rule.mode);
    const values = rule.values && new Set(rule.values);
    return [
      col,
      (key) => {
        const text = display(key);
        return (
          matches(text) &&
          (!values || values.has(text) !== !!rule.exclude) &&
          (rule.color == null || (sheet.cells[key]?.style?.background || "") === rule.color)
        );
      },
    ];
  });
  return (row) =>
    rules.every(([column, match]) => {
      const key = column + (row + 1);
      return match(key, row);
    });
}
