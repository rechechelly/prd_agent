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
