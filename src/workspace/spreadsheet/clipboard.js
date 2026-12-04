import { address } from "./geometry";
import { translateFormula, cellFromText } from "../../../shared/workbook.mjs";

import { parseDelimited, quoteField } from "./delimited";

import { checkSize } from "./ranges";

const mime = "application/x-xuye-cells+json";
function tsv(input) {
  const matrix = [];
  parseDelimited(input, "\t", (cells) => {
    checkSize(matrix.length + 1, cells.length);
    matrix.push(cells.map(cellFromText));
  });
  return matrix;
}

function documentTable(html) {
  const dom = new DOMParser().parseFromString(html, "text/html");
  const table = dom.querySelector("table");
  // ProseMirror may put a copied CellSelection directly under a tbody or tr.
  if (!table && !/^\s*<(?:tbody|tr|td|th)\b/i.test(html)) return;
  const root =
    table ||
    new DOMParser().parseFromString("<table>" + html + "</table>", "text/html").querySelector("table");
  const matrix = [];
  for (const [r, tr] of Array.from(root.rows).entries()) {
    const row = (matrix[r] ||= []);
    let col = 0;
    for (const el of tr.cells) {
      while (row[col]) col++;
      const height = Math.max(1, el.rowSpan),
        width = Math.max(1, el.colSpan);
      checkSize(r + height, col + width);
      for (let y = r; y < r + height; y++) {
        const dest = (matrix[y] ||= []);
        for (let x = col; x < col + width; x++) dest[x] = {};
      }
      for (const br of el.querySelectorAll("br")) br.replaceWith("\n");
      const content = Array.from(el.childNodes, (n) => n.textContent)
        .join(el.children.length && el.firstElementChild?.tagName === "P" ? "\n" : "")
        .trim();
      const attrs = el.style,
        style = {};
      if (el.querySelector("b,strong") || attrs.fontWeight === "bold" || Number(attrs.fontWeight) >= 600)
        style.bold = true;
      if (el.querySelector("i,em") || attrs.fontStyle === "italic") style.italic = true;
      if (el.querySelector("u") || attrs.textDecoration.includes("underline")) style.underline = true;
      if (el.querySelector("s,strike,del")) style.strike = true;
      if (["left", "center", "right"].includes(attrs.textAlign)) style.align = attrs.textAlign;
      const color = attrs.color || el.querySelector("[style*=color]")?.style.color;
      if (color) style.color = color;
      const background =
        attrs.backgroundColor || el.querySelector("[style*=background]")?.style.backgroundColor;
      if (background) style.background = background;
      row[col] = { ...cellFromText(content), ...(Object.keys(style).length && { style }) };
      col += width;
    }
  }
  return matrix.length ? matrix : undefined;
}

export function paintCell(el, style = {}) {
  el.style.fontWeight = style.bold ? "700" : "";
  el.style.fontStyle = style.italic ? "italic" : "";
  el.style.textDecoration = [style.underline && "underline", style.strike && "line-through"]
    .filter(Boolean)
    .join(" ");
  el.style.color = style.color || "";
  el.style.backgroundColor = style.background || "";
  el.style.textAlign = style.align || "";
}

export function writeClipboard(data, sheet, rows, columns, display) {
  checkSize(rows.length, columns.length);
  const matrix = [],
    lines = [],
    table = document.createElement("table");
  for (const row of rows) {
    const tr = table.insertRow(),
      cells = [],
      texts = [];
    for (const col of columns) {
      const key = address(row, col),
        cell = sheet.cells[key] || {},
        text = display(key);
      const td = tr.insertCell();
      paintCell(td, cell.style);
      let inside = td;
      for (const [active, tag] of [
        [cell.style?.bold, "strong"],
        [cell.style?.italic, "em"],
        [cell.style?.underline, "u"],
        [cell.style?.strike, "s"],
      ]) {
        if (active) inside = inside.appendChild(document.createElement(tag));
      }
      inside.textContent = text;
      texts.push(quoteField(text, "\t"));
      cells.push(cell);
    }
    matrix.push(cells);
    lines.push(texts.join("\t"));
  }
  data.setData("text/html", table.outerHTML);
  data.setData("text/plain", lines.join("\n"));
  data.setData(mime, JSON.stringify({ rows, columns, matrix }));
}

export function readClipboard(data) {
  const tagged = data.getData(mime);
  if (tagged) {
    try {
      const { rows, columns, matrix } = JSON.parse(tagged);
      if (
        Array.isArray(rows) &&
        rows.every(Number.isSafeInteger) &&
        Array.isArray(columns) &&
        columns.every(Number.isSafeInteger) &&
        Array.isArray(matrix) &&
        matrix.length === rows.length &&
        matrix.every((row) => Array.isArray(row) && row.length === columns.length)
      )
        return {
          matrix,
          styled: true,
          at(cell, r, c, row, column) {
            return cell.formula
              ? { ...cell, formula: translateFormula(cell.formula, row - rows[r], column - columns[c]) }
              : cell;
          },
        };
    } catch {
      /* Other clipboard flavors remain available. */
    }
  }
  const html = data.getData("text/html"),
    text = data.getData("text/plain");
  const matrix = (html && documentTable(html)) || (text && tsv(text));
  if (matrix) return { matrix, styled: !!html, at: (cell) => cell };
}
