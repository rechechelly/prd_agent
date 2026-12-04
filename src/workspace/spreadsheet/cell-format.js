import SSF from "ssf";

const formats = { general: "General", number: "#,##0.00", currency: '"¥"#,##0.00', percent: "0.00%" };
export function numberFormat(style) {
  return style?.numberFormat || formats[style?.format] || "General";
}
export function formatValue(value, style, date1904 = false) {
  if (value == null) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value !== "number" || numberFormat(style) === "General") return String(value);
  try { return SSF.format(numberFormat(style), value, { date1904 }); }
  catch { return String(value); }
}
