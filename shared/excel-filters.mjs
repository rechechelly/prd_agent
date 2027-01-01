import JSZip from "jszip";
import { SaxesParser } from "saxes";
import SSF from "ssf";
import { cellAddress, columnLabel } from "./table-cells.mjs";
import { workbookRange } from "./workbook.mjs";
import { formatCellValue } from "./workbook-format.mjs";

// Worksheet XML can be hundreds of MB. Read one ZIP entry at a time, retaining
// only AutoFilter metadata and outline summary markers.
function scanXml(entry, visit) {
  if (!entry) return;
  return new Promise((resolve, reject) => {
    const parser = new SaxesParser({ position: false }), stack = [];
    parser.on("opentag", ({name, attributes}) => {
      const local = name.slice(name.lastIndexOf(":") + 1);
      visit(local, attributes, stack);
      stack.push(local);
    });
    parser.on("closetag", () => stack.pop());
    const stream = entry.internalStream("string");
    stream.on("error", reject);
    stream.on("data", chunk => {
      try { parser.write(chunk); }
      catch (error) { stream.pause(); reject(error); }
    });
    stream.on("end", () => {
      try { parser.close(); resolve(); }
      catch (error) { reject(error); }
    });
    stream.resume();
  });
}
const enabled = value => value === "1" || value === "true";
const relationId = attrs => attrs["r:id"] ?? Object.entries(attrs).find(([name]) => name.endsWith(":id"))?.[1];

async function relationships(zip, part) {
  const slash = part.lastIndexOf("/");
  const path = part.slice(0, slash + 1) + "_rels/" + part.slice(slash + 1) + ".rels";
  const targets = new Map();
  await scanXml(zip.file(path), (tag, a) => {
    if (tag === "Relationship" && a.TargetMode !== "External" && /\/(worksheet|table)$/.test(a.Type))
      targets.set(a.Id, new URL(a.Target, "https://xlsx.invalid/" + part).pathname.slice(1));
  });
  return targets;
}

async function filterMetadata(entry) {
  const info = { groups: [], tables: [], collapsed: [], filterMode: false };
  let group, column;
  await scanXml(entry, (tag, a, stack) => {
    const parent = stack.at(-1);
    if (parent === "sheetData" && tag === "row" && enabled(a.collapsed)) info.collapsed.push(Number(a.r));
    else if (parent === "worksheet" && tag === "sheetPr") info.filterMode = enabled(a.filterMode);
    else if (parent === "tableParts" && tag === "tablePart") info.tables.push(relationId(a));
    else if ((parent === "worksheet" || parent === "table") && tag === "autoFilter" && a.ref) {
      group = { ref: a.ref, columns: [] };
      info.groups.push(group);
    } else if (stack[1] === "autoFilter" && group) {
      if (parent === "autoFilter" && tag === "filterColumn") {
        column = { index: Number(a.colId), entries: [] };
        group.columns.push(column);
      } else if (column && parent === "filterColumn") {
        if (tag === "extLst" && column.kind) return;
        column.kind = tag;
        column.blank = enabled(a.blank);
        column.and = enabled(a.and);
      } else if (column && (parent === "filters" || parent === "customFilters")) {
        column.entries.push({ tag, ...a });
      }
    }
  });
  for (const grp of info.groups) grp.columns = grp.columns.filter(col => col.kind);
  return info;
}

export async function excelFilterReader(bytes, { maxExpandedBytes } = {}) {
  const zip = await JSZip.loadAsync(bytes);
  if (maxExpandedBytes) {
    let total = 0;
    if (!zip.file("xl/workbook.xml")) throw Error("Missing xl/workbook.xml");
    for (const entry of Object.values(zip.files)) {
      if (entry.dir) continue;
      total += entry._data.uncompressedSize;
      if (!Number.isSafeInteger(total) || total > maxExpandedBytes)
        throw Error("Expanded workbook exceeds the workspace limit");
    }
  }
  const tableParts = new Map();
  for (const entry of zip.file(/^xl\/tables\/[^/]+\.xml$/)) {
    tableParts.set(entry.name, (await filterMetadata(entry)).groups);
    // ExcelJS's table reader rejects legal filter kinds (e.g. colorFilter)
    // and discards value selections. Its cell reader doesn't need table parts.
    zip.remove(entry.name);
  }
  const workbook = "xl/workbook.xml", paths = new Map();
  const targets = await relationships(zip, workbook);
  await scanXml(zip.file(workbook), (tag, attrs, stack) => {
    if (tag === "sheet" && stack.at(-1) === "sheets") paths.set(attrs.name, targets.get(relationId(attrs)));
  });
  return {
    bytes: tableParts.size ? await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }) : bytes,
    async sheet(source) {
      const path = paths.get(source.name);
      if (!path || (!source.autoFilter && !tableParts.size)) return;
      const rels = tableParts.size ? await relationships(zip, path) : new Map();
      if (!source.autoFilter && ![...rels.values()].some(target => tableParts.has(target))) return;
      const info = await filterMetadata(zip.file(path));
      for (const id of info.tables) info.groups.push(...(tableParts.get(rels.get(id)) || []));
      return info;
    }
  };
}

const dateFields = [["year", "y"], ["month", "m"], ["day", "d"], ["hour", "H"], ["minute", "M"], ["second", "S"]];
function dateMatches(entry, parts) {
  const end = dateFields.findIndex(([field]) => field === entry.dateTimeGrouping);
  return parts && end >= 0 && dateFields.slice(0, end + 1).every(([field, key]) => Number(entry[field]) === parts[key]);
}

function excelWildcard(pattern) {
  // The only wildcards are * and ?. ~ quotes a literal wildcard or tilde.
  const anyText = Symbol(), oneChar = Symbol();
  const tokens = (pattern.toLocaleLowerCase().match(/~[*?~]|[\s\S]/gu) || []).map(token => {
    if (token === "*") return anyText;
    if (token === "?") return oneChar;
    return token.startsWith("~") && token.length === 2 ? token[1] : token;
  });
  return text => {
    const chars = [...text.toLocaleLowerCase()];
    let i = 0, t = 0, star = -1, afterStar = 0;
    while (i < chars.length) {
      if (tokens[t] === anyText) {
        star = t++;
        afterStar = i;
      } else if (tokens[t] === oneChar || tokens[t] === chars[i]) {
        i++;
        t++;
      } else if (star >= 0) {
        t = star + 1;
        i = ++afterStar;
      } else return false;
    }
    while (tokens[t] === anyText) t++;
    return t === tokens.length;
  };
}

function customComparison({ operator = "equal", val = "" }) {
  if (!["equal", "notEqual", "lessThan", "lessThanOrEqual", "greaterThan", "greaterThanOrEqual"].includes(operator)) return;
  const numeric = val.trim() !== "" && Number.isFinite(Number(val));
  const wildcard = /[*?~]/.test(val) && ["equal", "notEqual"].includes(operator);
  const pattern = wildcard && excelWildcard(val);
  return (raw, display) => {
    const asNumber = typeof raw === "number" && numeric;
    const left = asNumber ? raw : display.toLocaleLowerCase(), right = asNumber ? Number(val) : val.toLocaleLowerCase();
    if (operator === "equal" || operator === "notEqual")
      return (pattern ? pattern(display) : left === right) === (operator === "equal");
    if (raw == null || raw === "") return false;
    if (numeric && !asNumber) return false;
    if (operator === "lessThan") return left < right;
    if (operator === "lessThanOrEqual") return left <= right;
    return operator === "greaterThan" ? left > right : left >= right;
  };
}

function columnMatcher(column, date1904) {
  if (column.kind === "customFilters") {
    const checks = column.entries.map(entry => entry.tag === "customFilter" && customComparison(entry));
    if (!checks.length || checks.some(check => !check)) return;
    return (raw, text) => checks[column.and ? "every" : "some"](check => check(raw, text));
  }
  if (column.kind !== "filters" || column.entries.some(e => !["filter", "dateGroupItem"].includes(e.tag))) return;
  const values = new Set(column.entries.filter(e => e.tag === "filter").map(e => (e.val ?? "").toLocaleLowerCase()));
  const dates = column.entries.filter(e => e.tag === "dateGroupItem");
  return (raw, text) => {
    if (raw == null || raw === "") return column.blank || values.has("");
    if (values.has(text.toLocaleLowerCase()) || values.has(String(raw).toLocaleLowerCase())) return true;
    if (typeof raw === "boolean" && values.has(raw ? "1" : "0")) return true;
    if (dates.length && typeof raw === "number") {
      const parts = SSF.parse_date_code(raw, {date1904});
      return dates.some(entry => dateMatches(entry, parts));
    }
    return false;
  };
}

function collapsedDetails(info, source) {
  const rows = new Set(), step = source.properties.outlineProperties?.summaryBelow === false ? 1 : -1;
  for (const number of info.collapsed) {
    const summary = source.findRow(number);
    if (!summary) continue;
    if (summary.hidden && summary.outlineLevel) rows.add(number);
    for (let i = number + step; (source.findRow(i)?.outlineLevel || 0) > summary.outlineLevel; i += step)
      rows.add(i);
  }
  return rows;
}

function filterValue(sheet, source, row, col, date1904) {
  const cell = sheet.cells[col.name + row];
  let raw = cell?.value;
  if (cell?.formula) {
    raw = source.findRow(row)?.findCell(col.number)?.result;
    if (raw instanceof Date) raw = raw.getTime() / 86400000 + (date1904 ? 24107 : 25569);
    else if (raw?.error) raw = raw.error;
  }
  return [raw, formatCellValue(SSF.format, raw, cell?.style, date1904)];
}

export function restoreExcelFilters(sheet, source, info, date1904) {
  if (!info?.groups.length) return;
  const active = info.groups.filter(group => group.columns.length);
  const groups = active.length ? active : [info.groups[0]];
  const combined = groups.length > 1, excluded = new Set(), rules = {};
  const hidden = new Set(sheet.hiddenRows), manual = new Set(hidden), collapsed = collapsedDetails(info, source);
  const bounds = groups.map(group => workbookRange(group.ref));
  const first = cellAddress(Math.min(...bounds.map(b => b.top)), Math.min(...bounds.map(b => b.left)));
  const last = cellAddress(Math.max(...bounds.map(b => b.bottom)), Math.max(...bounds.map(b => b.right)));
  sheet.filterRange = first + ":" + last;
  sheet.filterHeaderRow = Math.min(...bounds.map(b => b.top));
  for (const [i, group] of groups.entries()) {
    const {top, bottom, left, right} = bounds[i];
    const columns = group.columns.map(col => {
      const number = left + col.index;
      const values = new Set(col.entries.filter(e => e.tag === "filter").map(e => e.val ?? ""));
      if (col.blank) values.add("");
      return { number, name: columnLabel(number), match: columnMatcher(col, date1904), values, rejectedValues: new Set(), mask: [] };
    }).filter(col => Number.isSafeInteger(col.number) && col.number >= left && col.number <= right);
    if (!columns.length && info.filterMode && !active.length)
      columns.push({ number: left, name: columnLabel(left), mask: [] });
    if (!columns.length) continue;
    const unknown = columns.find(col => !col.match);
    const known = columns.filter(col => col.match);
    const end = Math.min(bottom, source.rowCount);
    for (let row = top + 1; row <= end; row++) {
      let rejected = false;
      for (const col of known) {
        const [raw, display] = filterValue(sheet, source, row, col, date1904);
        if (col.match(raw, display)) {
          if (!combined) col.values.add(display);
        } else {
          rejected = true;
          if (!combined) col.rejectedValues.add(display);
        }
      }
      // OOXML stores one hidden bit. A hidden row passing all criteria is
      // manually hidden; an explicit collapsed outline is independent of filters.
      const savedHidden = hidden.has(row) && !collapsed.has(row);
      if (rejected || (unknown && savedHidden)) {
        if (!collapsed.has(row)) manual.delete(row);
        if (combined) excluded.add(row);
        else if (!rejected) unknown.mask.push(row);
      }
    }
    if (!combined) {
      for (const col of known) {
        // Different raw numbers/dates can share one display label. The saved
        // selection then cannot be expressed by the workbench's value checklist.
        if ([...col.values].some(label => col.rejectedValues.has(label))) {
          for (let row = top + 1; row <= end; row++) {
            if (!col.match(...filterValue(sheet, source, row, col, date1904))) col.mask.push(row);
          }
          rules[col.name] = { hiddenRows: col.mask };
        } else rules[col.name] = { values: [...col.values] };
      }
      if (unknown) rules[unknown.name] = { hiddenRows: unknown.mask };
    }
  }
  if (combined) rules[columnLabel(Math.min(...bounds.map(b => b.left)))] = { hiddenRows: [...excluded].sort((a, b) => a - b) };
  if (Object.keys(rules).length) sheet.filters = rules;
  if (manual.size) sheet.hiddenRows = [...manual];
  else delete sheet.hiddenRows;
}
