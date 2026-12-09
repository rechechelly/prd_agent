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

export function paintCell(el, style = {}, value) {
  const align = style.align || (typeof value === "number" ? "right" : "");
  el.style.fontFamily = style.fontFamily || "";
  el.style.fontSize = style.fontSize ? style.fontSize + "pt" : "";
  el.style.alignContent = style.vertical === "top" ? "start" : style.vertical === "bottom" ? "end" : "";
  el.style.verticalAlign = style.vertical || "";
  el.style.whiteSpace = style.wrap ? "pre-wrap" : "";
  el.style.overflowWrap = style.wrap ? "anywhere" : "";
  const requestedIndent = (style.indent || 0) * 12;
  // Padding must fit the grid cell's own box, including room for a filter button.
  const width = parseFloat(el.style.width);
  const indent = Number.isFinite(width) ? Math.min(requestedIndent, Math.max(0, width - 32)) : requestedIndent;
  el.style.paddingInlineStart = indent && align !== "right" ? 7 + indent + "px" : "";
  el.style.paddingInlineEnd = indent && align === "right" ? `calc(var(--ss-end-padding, 7px) + ${indent}px)` : "";
  if (Number.isInteger(style.border)) {
    for (const [i, side] of ["Top", "Right", "Bottom", "Left"].entries())
      if (style.border & (1 << i)) el.style["border" + side] = "1px solid #454752";
  }
  el.style.fontWeight = style.bold ? "700" : "";
  el.style.fontStyle = style.italic ? "italic" : "";
  el.style.textDecoration = [style.underline && "underline", style.strike && "line-through"]
    .filter(Boolean)
    .join(" ");
  el.style.color = style.color || "";
  el.style.backgroundColor = style.background || "";
  el.style.textAlign = align;
}

export function measureCell(text, width, cell, filterHeading, value) {
  const node = document.createElement("div");
  node.className = filterHeading ? "ss-cell ss-measure-filter" : "ss-cell";
  node.textContent = text;
  node.style.width = width + "px";
  paintCell(node, cell.style, value);
  return node;
}
