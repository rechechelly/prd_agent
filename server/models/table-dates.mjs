const englishMonths = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

function dateParts(text) {
  const value = text.trim();
  const numeric = /^(\d{4})([-/.])(\d{1,2})(?:\2(\d{1,2}))?$/.exec(value);
  if (numeric) {
    const year = Number(numeric[1]), month = Number(numeric[3]), day = Number(numeric[4] ?? 1);
    if (year < 1000 || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return;
    return {year, month};
  }
  const named = /^([a-z]{3})[-–](\d{2}|[1-9]\d{3})$/i.exec(value);
  if (!named) return;
  const month = englishMonths.indexOf(named[1].toLowerCase()) + 1;
  if (month) return {year:Number(named[2]), month};
}

// A two-digit year must have one matching four-digit example in the requested column or instruction.
export function yearMonthFormatter(values, exampleYear) {
  const years = new Map();
  function remember(year) {
    const suffix = year % 100;
    years.set(suffix, years.has(suffix) && years.get(suffix) !== year ? null : year);
  }
  if (exampleYear !== undefined) {
    if (!Number.isInteger(exampleYear) || exampleYear < 1000 || exampleYear > 9999) throw RangeError("example_year 须为四位示例年份");
    remember(exampleYear);
  }
  for (const value of values) {
    const parts = dateParts(value);
    if (parts?.year >= 1000) remember(parts.year);
  }
  return text => {
    const parts = dateParts(text);
    if (!parts) return;
    const year = parts.year < 100 ? years.get(parts.year) : parts.year;
    if (year) return year + "-" + String(parts.month).padStart(2, "0");
  };
}

// Column proposals expand only into whole cells that the editor made writable in this snapshot.
export function completionDateEdits(plans, input, targets, grid, excluded, limit) {
  if (!grid || !input.documentLayout || !limit) return [];
  const columns = new Map();
  for (const {target, format, example_year} of plans) {
    if (format !== "YYYY-MM" || typeof target !== "string" || columns.has(target)) continue;
    const match = /^(?:(T[1-9]\d{0,5})\.)?([A-Z]{1,3})$/.exec(target);
    if (!match) continue;
    const table = input.tables ? input.tables.find(t => t.id === match[1]) : !match[1] && input.table;
    if (!table) continue;
    const values = Object.entries(grid.cells).filter(([key]) => key.replace(/\d+$/, "") === target && key !== target + "1")
      .map(([,value]) => value);
    const rule = [String(input.before || "").slice(-3500), String(table.leadIn || "").slice(-1500), grid.cells[target + "1"]].join("\n");
    const monthPattern = /YYYY-MM(?![-/.]DD)|\b\d{4}-\d{2}\b(?![-/.]\d)/i;
    if (!monthPattern.test(rule) && !values.some(v => /^\d{4}-\d{2}$/.test(v.trim()))) continue;
    const example = Number.isInteger(example_year) && example_year >= 1000 && example_year <= 9999 &&
      new RegExp("(?:^|[^0-9])" + example_year + "(?:年|[-/.]\\d{1,2}\\b)").test(rule) ? example_year : undefined;
    columns.set(target, {month:yearMonthFormatter(values, example), edits:[]});
  }
  for (const {key, text} of targets) {
    const col = key.replace(/\d+$/, "");
    const plan = columns.get(col);
    if (!plan || key === col + "1" || excluded.has(key) || !text || text !== grid.cells[key]) continue;
    const value = plan.month(text);
    if (value && value !== text) plan.edits.push({target:key, old_text:text, new_text:value});
  }
  const changes = [];
  for (let row = 0; changes.length < limit; row++) {
    const previous = changes.length;
    for (const {edits} of columns.values()) {
      if (edits[row]) changes.push(edits[row]);
      if (changes.length === limit) break;
    }
    if (previous === changes.length) break;
  }
  return changes;
}
