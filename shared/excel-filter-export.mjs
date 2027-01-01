import SSF from "ssf";
import JSZip from "jszip";
import { cellAddress, cellIndices } from "./table-cells.mjs";
import { filterHeaderRow, rowFilter } from "./workbook-filters.mjs";
import { workbookRange } from "./workbook.mjs";
import { formatCellValue } from "./workbook-format.mjs";

function valueList(values) {
  const blank = values.has("") ? ' blank="1"' : "";
  const items = [];
  for (const value of values) {
    if (!value) continue;
    const escaped = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
      .replace(/[&"<>\t\n\r]/g, c => "&#" + c.charCodeAt(0) + ";");
    items.push('<filter val="' + escaped + '"/>');
  }
  return "<filters" + blank + ">" + items.join("") + "</filters>";
}

export function setExcelFilter(target, sheet, date1904, describe) {
  const header = filterHeaderRow(sheet);
  if (!header) return;
  const rules = Object.entries(sheet.filters || {});
  const lastCol = Math.max(1, target.columnCount, ...rules.map(([col]) => cellIndices(col + "1").column + 1));
  const ref = sheet.filterRange || "A" + header + ":" + cellAddress(Math.max(header, target.rowCount), lastCol);
  target.autoFilter = ref;
  if (!rules.length) return;

  function value(_, key) {
    const cell = sheet.cells[key];
    if (!cell?.formula) return cell?.value ?? "";
    const result = describe(sheet.id, key);
    return result.error ?? result.value;
  }
  const display = key => formatCellValue(SSF.format, value(sheet.id, key), sheet.cells[key]?.style, date1904);
  const { left, bottom } = workbookRange(ref);
  const columns = rules.map(([name, rule]) => ({
    name, id: cellIndices(name + "1").column + 1 - left,
    accepts: rowFilter(sheet, { [name]: rule }, value, display),
    selected: new Set(), rejected: new Set(),
  }));
  target.eachRow(row => {
    if (row.number <= header || row.number > bottom) return;
    for (const col of columns) {
      const label = display(col.name + row.number);
      if (col.accepts(row.number - 1)) col.selected.add(label);
      else {
        row.hidden = true;
        col.rejected.add(label.toLowerCase());
      }
    }
  });

  // A color or saved row mask may distinguish equal labels. In that case
  // retain the visible rows and Excel's clearable filter mode.
  if (columns.some(col => [...col.selected].some(v => col.rejected.has(v.toLowerCase())))) return "";
  return columns.map(col =>
    '<filterColumn colId="' + col.id + '">' + valueList(col.selected) + '</filterColumn>'
  ).join("");
}

export async function writeFilteredExcel(excel, criteria) {
  const bytes = await excel.xlsx.writeBuffer();
  if (!criteria.size) return bytes;
  // ExcelJS emits the filter range but omits column criteria and filterMode.
  const zip = await JSZip.loadAsync(bytes);
  for (const [id, columns] of criteria) {
    const path = "xl/worksheets/sheet" + id + ".xml";
    let xml = await zip.file(path).async("string");
    xml = xml.includes("<sheetPr>")
      ? xml.replace("<sheetPr>", '<sheetPr filterMode="1">')
      : xml.replace(/<worksheet\b[^>]*>/, tag => tag + '<sheetPr filterMode="1"/>');
    if (columns) xml = xml.replace(/<autoFilter ref="([^"]+)"\/>/, (_, ref) =>
      '<autoFilter ref="' + ref + '">' + columns + '</autoFilter>');
    zip.file(path, xml);
  }
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}
