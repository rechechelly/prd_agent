const formats = { general: "General", number: "#,##0.00", currency: '"¥"#,##0.00', percent: "0.00%", date: "yyyy-mm-dd", time: "hh:mm:ss", text: "@", accounting: '"¥"* #,##0.00', fraction: "# ?/?", scientific: "0.00E+00" };
export function numberFormat(style) {
  return style?.numberFormat || formats[style?.format] || "General";
}
export function formatCellValue(format, value, style, date1904 = false) {
  if (value == null) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value !== "number" || numberFormat(style) === "General") return String(value);
  try {
    const code = numberFormat(style);
    if (code === "[$-804]dddd") {
      const day = format("dddd", value, { date1904 });
      return ({Sunday:"星期日", Monday:"星期一", Tuesday:"星期二", Wednesday:"星期三", Thursday:"星期四", Friday:"星期五", Saturday:"星期六"})[day] ?? day;
    }
    return format(code, value, { date1904 });
  }
  catch { return String(value); }
}
