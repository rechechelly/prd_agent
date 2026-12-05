import SSF from "ssf";
import { cellFromText } from "../../../shared/workbook.mjs";
import { formatCellValue } from "../../../shared/workbook-format.mjs";
export { numberFormat } from "../../../shared/workbook-format.mjs";

export const formatValue = (value, style, date1904) => formatCellValue(SSF.format, value, style, date1904);

export function formattedCellInput(raw, style, date1904) {
  if (style?.format === "text" && raw) return { value: raw };
  const match = style?.format === "date" && /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(raw.trim());
  if (match) {
    const [, year, month, day] = match.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (year >= (date1904 ? 1904 : 1900) && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) {
      const serial = date.getTime() / 86400000 + (date1904 ? 24107 : 25569);
      return { value: !date1904 && serial <= 60 ? serial - 1 : serial };
    }
  }
  return cellFromText(raw);
}
