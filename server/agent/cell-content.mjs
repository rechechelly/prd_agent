import { cellAddress } from "../../shared/table-cells.mjs";
import { defaultTreeAdapter as dom, parseFragment } from "parse5";
import { calculateCell } from "../models/table-calculation.mjs";
import { yearMonthFormatter } from "../models/table-dates.mjs";
import { fault } from "../storage.mjs";
import { isTableCell } from "./table-structure.mjs";
import { describeCellImages, editCellImage, isCellImageEdit } from "./cell-images.mjs";
import { documentCellInput, documentTableValues } from "../../shared/document-cell-formulas.mjs";
import { workbookRange, workbookRangeUpdates } from "../../shared/workbook.mjs";
import { restructureFormula } from "../../shared/workbook-formulas.mjs";

export function cellText(node, skipNestedTables = false) {
  if (node.nodeName === "#text") return node.value;
  if (node.tagName === "br") return "\n";
  if (skipNestedTables && node.tagName === "table") return "";
  return (node.childNodes || []).map(child => cellText(child,skipNestedTables)).join(isTableCell(node) ? "\n" : "");
}

function cellAlignment(node) {
  return node.attrs.find(a => a.name === "style")?.value.match(/(?:^|;)\s*text-align\s*:\s*(left|center|right)\s*(?:;|$)/i)?.[1] ||
    node.attrs.find(a => a.name === "align")?.value;
}

function mergedAttributes(node) {
  const spans = {};
  for (const {name,value} of node.attrs) {
    if ((name !== "rowspan" && name !== "colspan") || !/^\d+$/.test(value.trim())) continue;
    const n = Number(value);
    if (Number.isSafeInteger(n) && (n > 1 || (name === "rowspan" && n === 0))) spans[name] = n;
  }
  return spans;
}

const attr = (node,name) => node.attrs.find(a => a.name === name)?.value;
function setAttr(node,name,value) {
  if (attr(node,name) === value) return false;
  node.attrs = node.attrs.filter(a => a.name !== name);
  if (value !== undefined) node.attrs.push({name,value});
  return true;
}
export function tableEntries(grid) {
  return Array.from(grid.cells, ([address,entry]) => ({address,...entry}));
}
export function documentTableCells(entries) {
  return Object.fromEntries(entries.map(({address,node}) =>
    [address,documentCellInput(cellText(node,true), attr(node,"data-cell-type"), attr(node,"data-formula"))]));
}
function tableValues(entries) {
  return documentTableValues(documentTableCells(entries));
}
export function describeCells(entries, referenceEntries = entries) {
  const describe = tableValues(referenceEntries);
  const headerValues = new Map(entries.filter(e => /^[A-Z]+1$/.test(e.address))
    .map(e => [e.address,cellText(e.node).slice(0,160)]));
  return entries.map(({address,node,header,headerCell}) => {
    const images = describeCellImages(node);
    return {
      cell:address, address, ...describe(address), header:headerValues.get(headerCell || address.replace(/\d+$/, "1")) ?? header,
      text:cellText(node), ...(images.length && { images }),
      align:cellAlignment(node) || "left", ...mergedAttributes(node),
    };
  });
}

export function isCellEdit(op) {
  return ["set_cells","fill_range","format_dates","calculate_column","import_file"].includes(op?.op) || isCellImageEdit(op?.op);
}

function setCellText(cell, value) {
  const escaped = value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll("\n","<br>");
  const [paragraph] = parseFragment("<p>" + escaped + "</p>").childNodes;
  const texts = [];
  let hasImage = false, hasBreak = false;
  function collect(node) {
    if (node.tagName === "table") fault("该格含嵌套表格，请选中内层单元格，或在文档中编辑具体段落。");
    if (node.tagName === "img") hasImage = true;
    if (node.tagName === "br") hasBreak = true;
    if (node.nodeName === "#text" && node.value.trim()) texts.push(node);
    for (const child of node.childNodes || []) collect(child);
  }
  collect(cell);
  if (texts.length === 1 && !hasBreak) {
    const [before] = texts, parent = before.parentNode;
    for (const child of paragraph.childNodes) dom.insertBefore(parent, child, before);
    dom.detachNode(before);
    return;
  }
  if (hasImage) {
    if (texts.length) fault("该格含图片及多段文字，请在文档中选中要改的文字；原有图文已保留。");
  } else cell.childNodes = [];
  dom.appendChild(cell, paragraph);
}

// Recalculate after each step for dependent edits, but judge only the final
// state: a later operation in the same batch may supply a missing input.
export function formulaAudit(table) {
  const written = new WeakSet();
  let errors = [], count = 0;
  return {
    written,
    reset() { errors = []; count = 0; },
    record(node, address, error) {
      if (!written.has(node)) return;
      count++;
      if (error && errors.length < 8) errors.push(table + "!" + address + " " + error);
    },
    verify() {
      if (errors.length) throw Error("本批已回滚，公式错误：" + errors.join("、") + "。可沿用原版本重试。");
      return count;
    },
  };
}

export function recalculateCells(entries, changed, structuralEdit, audit) {
  audit.reset();
  const formulas = entries.filter(({node}) => attr(node,"data-formula"));
  if (!formulas.length) return;
  if (structuralEdit) for (const {node} of formulas) {
    const formula = restructureFormula(attr(node,"data-formula"), "table", "table", structuralEdit);
    if (setAttr(node,"data-formula",formula)) {
      changed.add(node);
      audit.written.add(node);
    }
  }
  const describe = tableValues(entries);
  for (const {address,node} of formulas) {
    const {display,error} = describe(address);
    audit.record(node,address,error);
    if (display === cellText(node)) continue;
    setCellText(node,display);
    changed.add(node);
  }
}

function setMetadata(node, formula, type) {
  const formulaChanged = setAttr(node,"data-formula",formula);
  return setAttr(node,"data-cell-type",type) || formulaChanged;
}

function formatDates(entries, op, report) {
  if (!/^[A-Z]{1,4}$/.test(op.column) || op.format !== "YYYY-MM") fault("请指定日期列（例如 A）和格式 YYYY-MM");
  const cells = entries.filter(({address}) => address.replace(/\d+$/, "") === op.column);
  if (!cells.length) fault("日期列不存在或不在选区内");
  const data = cells.filter(({address}) => address !== op.column + "1")
    .map(({node}) => ({node, text:cellText(node)}));
  const month = yearMonthFormatter(data.map(c => c.text), op.example_year);
  const changed = [];
  let unchanged = 0, skipped = 0;
  for (const {node,text} of data) {
    const value = month(text);
    if (value === undefined) { skipped++; continue; }
    if (value === text) { unchanged++; continue; }
    // Replacing a whole rich cell could erase nested content or independently styled fragments.
    const texts = [];
    function visit(child) {
      if (child.nodeName === "#text" && child.value.trim()) texts.push(child);
      if (child.tagName !== "table") child.childNodes?.forEach(visit);
    }
    visit(node);
    if (texts.length !== 1 || texts[0].value.trim() !== text.trim()) { skipped++; continue; }
    texts[0].value = value;
    setMetadata(node,undefined,"text");
    changed.push(node);
  }
  report.changed = (report.changed ?? 0) + changed.length;
  report.unchanged = (report.unchanged ?? 0) + unchanged;
  report.skipped = (report.skipped ?? 0) + skipped;
  return changed;
}

function calculateColumn(entries, op, grid, report) {
  const {column,calc} = op;
  const columns = new Set(Object.keys(grid.cells).map(address => address.replace(/\d+$/, "")));
  const refs = calc.refs.filter(ref => typeof ref === "string");
  if (!refs.length || refs.some(ref => !columns.has(ref))) fault("按行计算的 refs 需要引用本表的列字母，例如 A、B，可附数字常量。");
  const targets = entries.filter(({address}) => address.replace(/\d+$/, "") === column);
  if (!targets.length) fault("目标列不存在或不在选区内");
  const changed = [];
  Object.assign(report,{changed:0,unchanged:0,skipped:0});
  for (const {address,node} of targets) {
    const row = address.slice(column.length);
    if (row === "1") continue;
    let value;
    try {
      value = calculateCell({...calc,refs:calc.refs.map(ref => typeof ref === "string" ? ref + row : ref)}, grid, address, true);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      report.skipped++;
      continue;
    }
    if (value === grid.cells[address]) { report.unchanged++; continue; }
    setCellText(node,value);
    setMetadata(node);
    changed.push(node);
  }
  report.changed = changed.length;
  return changed;
}

export function updateCells(entries, op, report = {}, referenceEntries = entries, audit) {
  if (op.op === "format_dates") return formatDates(entries, op, report);
  if (isCellImageEdit(op.op)) {
    const target = entries.find(entry => entry.address === op.cell);
    if (!target) fault("目标图片的单元格未选中");
    return editCellImage(target.node, op) ? [target.node] : [];
  }
  const grid = {cells:Object.fromEntries(referenceEntries.map(e => [e.address, cellText(e.node)]))};
  if (op.op === "calculate_column") return calculateColumn(entries,op,grid,report);
  const fill = op.op === "fill_range";
  const selected = new Map(entries.map(e => [e.address, e.node]));
  const covered = new Set();
  if (fill) {
    const {top,bottom,left,right} = workbookRange(op.range);
    if (op.only_empty) {
      for (const entry of referenceEntries) {
        if ((entry.rowspan === 1 && entry.colspan === 1) || !selected.has(entry.address)) continue;
        for (let r = Math.max(top, entry.row + 1); r <= Math.min(bottom, entry.row + entry.rowspan); r++)
          for (let c = Math.max(left, entry.column + 1); c <= Math.min(right, entry.column + entry.colspan); c++) {
            const key = cellAddress(r, c);
            if (key !== entry.address) covered.add(key);
          }
      }
    }
    if ((bottom-top+1)*(right-left+1) > entries.length + covered.size) fault("填充范围超出了表格、选区或包含非锚点的合并格");
  }
  const changes = fill ? workbookRangeUpdates(op) : op.cells;
  if (!fill && (!Array.isArray(changes) || !changes.length)) fault("请提供要修改的单元格");
  const seen = new Set(), changed = new Set();
  for (const change of changes) {
    const cell = fill ? change.address : change?.cell;
    if (covered.has(cell)) continue;
    const node = selected.get(cell);
    if (!node || seen.has(node)) fault("目标单元格未选中、超出表格、重复或不是合并格的左上角：" + cell + "。请按当前表的实际行列核对坐标。");
    if (op.op === "import_file" && Object.keys(mergedAttributes(node)).length)
      fault(cell + " 是合并格，请先 unmerge_cells。");
    seen.add(node);
    if (fill && op.only_empty && (cellText(node).trim() || attr(node,"data-formula") || describeCellImages(node).length)) continue;
    const {align, calc, formula} = change;
    const sources = ["value","formula","calc"].filter(k => Object.hasOwn(change,k));
    if (sources.length > 1 || (!sources.length && align === undefined)) fault("请提供 value、formula、calc 中的一项，或单独提供 align");
    if (formula !== undefined && (typeof formula !== "string" || !formula.startsWith("=") || formula.length > 8192))
      fault("公式须以 = 开头，最多 8192 字符");
    if (sources[0] === "value" && change.value !== null && !["string","boolean"].includes(typeof change.value) && !Number.isFinite(change.value))
      fault("value 须为文本、有限数字、布尔值或 null");
    if (sources.length) {
      const value = calc !== undefined ? calculateCell(calc, grid, cell, true) : change.value;
      const type = sources[0] === "value" && value != null ? (typeof value === "string" ? "text" : typeof value) : undefined;
      if (formula) audit.written.add(node);
      if (setMetadata(node,formula,type)) changed.add(node);
      if (!formula && String(value ?? "") !== grid.cells[cell]) {
        setCellText(node,String(value ?? ""));
        changed.add(node);
      }
    }
    if (align !== undefined) {
      if (!["left","center","right"].includes(align)) fault("align 须为 left、center 或 right");
      if (cellAlignment(node) === align) continue;
      changed.add(node);
      let style = node.attrs.find(a => a.name === "style");
      if (!style) node.attrs.push(style = {name:"style",value:""});
      style.value = style.value.split(";").filter(rule => rule.trim() && !/^\s*text-align\s*:/i.test(rule))
        .concat("text-align:" + align).join(";");
    }
  }
  return changed;
}
