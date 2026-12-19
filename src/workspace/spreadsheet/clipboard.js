import { ui } from "../../i18n.js";
import { address, ROWS, COLS } from "./geometry";
import { paintCell } from "./cell-format";
import { translateFormula, cellFromText } from "../../../shared/workbook.mjs";
import { documentCellInput } from "../../../shared/document-cell-formulas.mjs";

import { parseDelimited, quoteField } from "../../../shared/delimited.mjs";

import { checkSize, selectedChanges } from "./ranges";

const mime = "application/x-xuye-cells+json";
function tsv(input) {
  const matrix = [];
  parseDelimited(input, "\t", (cells) => {
    checkSize(matrix.length + 1, cells.length);
    matrix.push(cells.map(cellFromText));
  }, ui);
  return matrix;
}

function documentTable(html) {
  const dom = new DOMParser().parseFromString(html, "text/html");
  const table = dom.querySelector("table");
  // ProseMirror may put a copied CellSelection directly under a tbody or tr.
  if (!table && !/^\s*<(?:tbody|tr|td|th)\b/i.test(html)) return;
  const root =
    table || new DOMParser().parseFromString("<table>" + html + "</table>", "text/html").querySelector("table");
  const top = Number(root.dataset.xuyeRow), left = Number(root.dataset.xuyeCol);
  const fromDocument = Number.isInteger(top) && top >= 0 && top < ROWS &&
    Number.isInteger(left) && left >= 0 && left < COLS;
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
      const text = Array.from(el.childNodes, (n) => n.textContent)
        .join(el.children.length && el.firstElementChild?.tagName === "P" ? "\n" : "");
      const content = fromDocument ? text : text.trim();
      const attrs = el.style,
        style = {};
      if (el.querySelector("b,strong") || attrs.fontWeight === "bold" || Number(attrs.fontWeight) >= 600)
        style.bold = true;
      if (el.querySelector("i,em") || attrs.fontStyle === "italic") style.italic = true;
      if (el.querySelector("u") || attrs.textDecoration.includes("underline")) style.underline = true;
      if (el.querySelector("s,strike,del")) style.strike = true;
      // Excel and WPS may put alignment on the cell or on its paragraph.
      const block = el.querySelector("p, div");
      const align = (block?.style.textAlign || block?.getAttribute("align") ||
        attrs.textAlign || el.getAttribute("align") || "").toLowerCase();
      if (["left", "center", "right", "justify"].includes(align)) style.align = align;
      const color = attrs.color || el.querySelector("[style*=color]")?.style.color;
      if (color) style.color = color;
      const background =
        attrs.backgroundColor || el.querySelector("[style*=background]")?.style.backgroundColor;
      if (background) style.background = background;
      let copied;
      if (el.dataset.xuyeCell) {
        try {
          copied = JSON.parse(el.dataset.xuyeCell);
        } catch {
          /* Treat other HTML as ordinary table content. */
        }
      }
      const input = fromDocument && !el.dataset.formula
        ? documentCellInput(content, el.dataset.cellType)
        : cellFromText(content);
      row[col] = { ...input, ...(Object.keys(style).length && { style }) };
      if (copied && Number.isSafeInteger(copied.row) && Number.isSafeInteger(copied.col)) row[col] = copied;
      else if (el.dataset.formula?.startsWith("="))
        row[col] = { formula: el.dataset.formula, result: input.value ?? content, style,
          ...(fromDocument && { row: top + r, col: left + col }) };
      else if (el.dataset.cellType === "text") row[col] = { value: content, style };
      col += width;
    }
  }
  return matrix.length ? matrix : undefined;
}

export function writeClipboard(data, sheet, rows, columns, display, value) {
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
      const result = cell.formula ? value(sheet.id, key) : cell.value;
      paintCell(td, cell.style, result);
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
      const copied = {
        row,
        col,
        ...(cell.style && { style: cell.style }),
        ...(cell.formula ? { formula: cell.formula, result } : { value: cell.value }),
      };
      td.dataset.xuyeCell = JSON.stringify(copied);
      if (cell.formula) td.dataset.formula = cell.formula;
      else if (typeof cell.value === "string") td.dataset.cellType = "text";
      cells.push(copied);
    }
    matrix.push(cells);
    lines.push(texts.join("\t"));
  }
  data.setData("text/html", table.outerHTML);
  data.setData("text/plain", lines.join("\n"));
  data.setData(mime, JSON.stringify({ rows, columns, matrix }));
}

function pasteCell(cell, row, column, mode, sourceRow, sourceColumn) {
  const style = mode === "all" && cell.style ? { style: cell.style } : {};
  if (!cell.formula) return { value: cell.value ?? null, ...style };
  if (mode === "values") {
    if (!Object.hasOwn(cell, "result")) throw Error(ui("剪贴板仅包含公式文本，无法取得复制时的计算结果"));
    return { value: cell.result };
  }
  const formula =
    Number.isSafeInteger(sourceRow) && Number.isSafeInteger(sourceColumn)
      ? translateFormula(cell.formula, row - sourceRow, column - sourceColumn)
      : cell.formula;
  return { formula, ...style };
}

export function readClipboard(data, mode = "all") {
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
          styled: mode === "all",
          at(cell, row, column, r, c) {
            return pasteCell(cell, row, column, mode, rows[r], columns[c]);
          },
        };
    } catch {
      /* Other clipboard flavors remain available. */
    }
  }
  const html = data.getData("text/html"),
    text = data.getData("text/plain");
  const matrix = (html && documentTable(html)) || (text && tsv(text));
  if (matrix)
    return {
      matrix,
      styled: !!html && mode === "all",
      at: (cell, row, column) => pasteCell(cell, row, column, mode, cell.row, cell.col),
    };
}

export function pasteSelection(paste, sheet, geo, areas, set, select) {
  const area = areas.at(-1);
  const { matrix } = paste,
    height = matrix.length,
    width = matrix.reduce((max, r) => Math.max(max, r.length), 0);
  checkSize(height, width);
  if (!height || !width) return;
  const selected = areas;
  if (selected.length > 1) {
    if (height !== 1 || width !== 1) throw Error(ui("粘贴多行或多列时请选择一个连续区域"));
    const changes = selectedChanges(geo, selected, (r, c) => ({
      value: null,
      ...paste.at(matrix[0][0] || {}, r, c, 0, 0),
    }));
    set(
      changes.flatMap((cell) =>
        paste.styled && sheet.cells[cell.address]?.style
          ? [{ address: cell.address, style: null }, cell]
          : [cell],
      ),
    );
    return;
  }
  function destinations(start, count, limit, physical, hidden) {
    const out = [];
    for (let index = start; index < limit && out.length < count; index++) {
      const actual = physical(index);
      if (!hidden.has(actual)) out.push(actual);
    }
    if (out.length !== count) throw Error(ui("粘贴内容超出工作表可见范围"));
    return out;
  }
  const rows = destinations(
    geo.rank(area.top) ?? 0,
    height,
    geo.visible?.length ?? ROWS,
    geo.physical,
    geo.hiddenRows,
  );
  const columns = destinations(area.left, width, COLS, (i) => i, geo.hiddenCols);
  const cells = [];
  matrix.forEach((line, r) => {
    const row = rows[r];
    for (let c = 0; c < width; c++) {
      const col = columns[c],
        key = address(row, col),
        raw = paste.at(line[c] || {}, row, col, r, c);
      if (paste.styled && sheet.cells[key]?.style) cells.push({ address: key, style: null });
      cells.push({ address: key, value: null, ...raw });
    }
  });
  set(cells);
  select({ row: area.top, column: area.left }, { row: rows.at(-1), column: columns.at(-1) });
}

export async function copyToSystem(data) {
  if (navigator.clipboard?.write && typeof ClipboardItem === "function") {
    const formats = {};
    for (const type of ["text/plain", "text/html"]) formats[type] = new Blob([data.getData(type)], { type });
    await navigator.clipboard.write([new ClipboardItem(formats)]);
  } else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(data.getData("text/plain"));
}

export async function pasteFromSystem(fallback, mode) {
  if (!navigator.clipboard?.read) {
    if (fallback) return readClipboard(fallback, mode);
    if (!navigator.clipboard?.readText) throw Error(ui("请用 Ctrl/Cmd + V 粘贴剪贴板内容"));
    const data = new DataTransfer();
    data.setData("text/plain", await navigator.clipboard.readText());
    return readClipboard(data, mode);
  }
  let items;
  try {
    items = await navigator.clipboard.read();
  } catch (error) {
    if (fallback) return readClipboard(fallback, mode);
    throw error;
  }
  const data = new DataTransfer();
  for (const item of items)
    for (const type of ["text/html", "text/plain"]) {
      if (item.types.includes(type)) data.setData(type, await (await item.getType(type)).text());
    }
  return readClipboard(data, mode);
}
