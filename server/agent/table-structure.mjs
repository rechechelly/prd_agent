import { defaultTreeAdapter as dom, html } from "parse5";
import { buildTableGrid, maxTableSlots } from "../../shared/table-grid.mjs";

export const isTableCell = node => node.tagName === "td" || node.tagName === "th";
const element = (name, attrs = []) => dom.createElement(name, html.NS.HTML, attrs);
const attr = (node, name) => node.attrs.find(a => a.name === name);
const insert = (parent, node, next) => next ? dom.insertBefore(parent, node, next) : dom.appendChild(parent, node);

function span(node, name, throughGroup) {
  const raw = attr(node, name)?.value.trim();
  if (raw == null || raw === "") return 1;
  const n = Number(raw);
  if (/^0+$/.test(raw) && throughGroup) return throughGroup;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1)
    throw Error("目标表格的 " + name + " 属性无效，请先整理合并单元格");
  return n;
}
function putSpan(node, name, value) {
  const a = attr(node, name);
  if (value > 1) {
    if (a) a.value = String(value);
    else node.attrs.push({name, value:String(value)});
  } else if (a) node.attrs.splice(node.attrs.indexOf(a), 1);
}

export function tableRows(table) {
  return table.childNodes.flatMap(child => child.tagName === "tr" ? [child] :
    ["thead", "tbody", "tfoot"].includes(child.tagName) ? child.childNodes.filter(n => n.tagName === "tr") : []);
}

export function tableGrid(table) {
  return buildTableGrid(tableRows(table), row => row.childNodes.filter(isTableCell), (cell, remaining) => ({
    colspan: span(cell, "colspan"), rowspan: span(cell, "rowspan", remaining),
  }));
}

const widthAttrs = ["colwidth", "data-colwidth"];
const cellStyleAttrs = new Set(["class", "style", "align", "valign", "width", "scope"]);
function blankCell(template, sampleColumn, tag = template.node.tagName) {
  const attrs = template.node.attrs.filter(a => cellStyleAttrs.has(a.name) && (tag === "th" || a.name !== "scope"))
    .map(a => ({...a}));
  for (const name of widthAttrs) {
    const value = attr(template.node, name)?.value.split(",")[sampleColumn - template.column];
    if (value) attrs.push({name, value});
  }
  const node = element(tag, attrs);
  dom.appendChild(node, element("p"));
  return node;
}

// Only attached column definitions need shifting. Undeclared trailing columns are implicit in HTML.
function updateColgroups(table, at, count, adding, sample) {
  let start = 0;
  for (const group of table.childNodes.filter(n => n.tagName === "colgroup")) {
    const cols = group.childNodes.filter(n => n.tagName === "col");
    for (const col of cols.length ? cols : [group]) {
      const length = span(col, "span"), end = start + length;
      if (adding && start <= sample && sample < end) {
        if (length === 1 && col !== group) {
          const next = at <= start ? col : group.childNodes[group.childNodes.indexOf(col) + 1];
          for (let i = 0; i < count; i++) {
            const attrs = col.attrs.filter(a => ["class","style","width","align","valign"].includes(a.name)).map(a => ({...a}));
            insert(group, element("col", attrs), next);
          }
        } else putSpan(col, "span", length + count);
        return;
      }
      if (!adding) {
        const overlap = Math.min(end, at + count) - Math.max(start, at);
        if (overlap === length) dom.detachNode(col);
        else if (overlap > 0) putSpan(col, "span", length - overlap);
      }
      start = end;
    }
    if (cols.length && !group.childNodes.some(n => n.tagName === "col")) dom.detachNode(group);
  }
}

// A merged cell occupies the same node in every covered slot. After a band moves,
// place its original node at the surviving top-left slot, keeping rich content intact.
function materialize(grid, selected, sourceColumns) {
  const {matrix, rows, byNode} = grid;
  const bounds = new Map(), anchors = rows.map(() => []);
  matrix.forEach((line, r) => line.forEach((node, c) => {
    const rect = bounds.get(node);
    if (rect) {
      rect.bottom = r + 1;
      rect.right = Math.max(rect.right, c + 1);
    } else {
      bounds.set(node, {top:r, left:c, bottom:r + 1, right:c + 1});
      anchors[r].push(node);
    }
  }));
  for (const node of byNode.keys()) {
    const rect = bounds.get(node);
    if (!rect) selected.delete(node);
    if (!rect || node.parentNode !== rows[rect.top]) dom.detachNode(node);
  }
  for (const [node, {top,left,bottom,right}] of bounds) {
    const old = byNode.get(node);
    if (old && right - left !== old.colspan) {
      for (const name of widthAttrs) {
        const a = attr(node, name);
        if (!a) continue;
        const widths = a.value.split(",");
        a.value = sourceColumns.slice(left, right).map(c => widths[c - old.column] || "0").join(",");
      }
      putSpan(node, "colspan", right - left);
    }
    if (old && (bottom - top !== old.rowspan || attr(node, "rowspan")?.value === "0"))
      putSpan(node, "rowspan", bottom - top);
  }
  anchors.forEach((nodes, r) => {
    let next;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      if (!node.parentNode) insert(rows[r], node, next);
      next = node;
    }
  });
}

function addRows(grid, selected, group, at, count, sample) {
  const {rows, matrix, width, byNode} = grid;
  const next = rows[at]?.parentNode === group ? rows[at] : null;
  const selectedColumns = matrix[sample].map((_, c) => matrix.some(line => selected.has(line[c])));
  const template = matrix[sample];
  const bodyBelowHeaders = group.tagName === "tbody" && template.every(node => node.tagName === "th") &&
    at > sample && (at === matrix.length || matrix[at].some(node => node.tagName === "td"));
  const added = Array.from({length:count}, () => {
    const row = element("tr");
    insert(group, row, next);
    const line = Array.from({length:width}, (_, c) => {
      if (at && matrix[at] && matrix[at-1][c] === matrix[at][c]) return matrix[at][c];
      const cell = blankCell(byNode.get(template[c]), c, bodyBelowHeaders ? "td" : template[c].tagName);
      if (selectedColumns[c]) selected.add(cell);
      return cell;
    });
    return {row,line};
  });
  rows.splice(at, 0, ...added.map(a => a.row));
  matrix.splice(at, 0, ...added.map(a => a.line));
}

function addColumns(grid, selected, at, count, sample) {
  for (const line of grid.matrix) {
    const include = line.some(node => selected.has(node));
    const cells = Array.from({length:count}, () => {
      if (at && line[at] && line[at - 1] === line[at]) return line[at];
      const cell = blankCell(grid.byNode.get(line[sample]), sample);
      if (include) selected.add(cell);
      return cell;
    });
    line.splice(at, 0, ...cells);
  }
}

export function applyTableStructure(table, selected, op) {
  const grid = tableGrid(table);
  const {width, height, matrix} = grid;
  if (matrix.some(line => line.length !== width || line.includes(undefined)))
    throw Error("目标表格存在缺口，请先补齐表格再调整结构");
  const entry = grid.cells.get(op.cell);
  if (!entry || !selected.has(entry.node)) throw Error("请使用当前选区中的单元格坐标，合并格使用左上角坐标");
  const columns = Array.from({length:width}, (_, i) => i);
  const {row, column, rowspan, colspan} = entry;
  let structuralEdit;
  if (op.op === "merge_cells") {
    const end = grid.cells.get(op.end);
    if (!end || end.row < row || end.column < column)
      throw Error("合并范围请用左上格 cell 和右下格 end 指定");
    const bottom = end.row + end.rowspan, right = end.column + end.colspan;
    if (grid.rows[row].parentNode !== grid.rows[bottom - 1].parentNode)
      throw Error("合并单元格不能跨越表头、表体或表尾分区");
    const merged = new Set();
    for (let r = row; r < bottom; r++) {
      for (let c = column; c < right; c++) {
        const node = matrix[r][c], cell = grid.byNode.get(node);
        if (!selected.has(node) || cell.row < row || cell.column < column ||
            cell.row + cell.rowspan > bottom || cell.column + cell.colspan > right)
          throw Error("请选中完整的矩形范围，包含其中的所有合并格");
        merged.add(node);
        matrix[r][c] = entry.node;
      }
    }
    if (merged.size < 2) throw Error("合并至少需要两个单元格");
    // Retain typed/formula semantics when a single occupied cell survives the merge.
    const occupied = [...merged].filter(node => node.childNodes.some(function content(child) {
      return child.tagName === "img" || child.tagName === "table" || child.value?.trim() || child.childNodes?.some(content);
    }) || attr(node,"data-formula"));
    const metadata = (occupied.length === 1 ? occupied[0].attrs : [])
      .filter(a => a.name === "data-formula" || a.name === "data-cell-type");
    entry.node.attrs = entry.node.attrs.filter(a => a.name !== "data-formula" && a.name !== "data-cell-type").concat(metadata);
    if (metadata.length && occupied[0] !== entry.node) entry.node.childNodes = [];
    for (const node of merged) {
      if (node === entry.node) continue;
      if (metadata.length && node !== occupied[0]) continue;
      for (const child of [...node.childNodes]) {
        dom.detachNode(child);
        dom.appendChild(entry.node, child);
      }
    }
  } else if (op.op === "split_cell") {
    if (Object.keys(op).some(k => !["op","cell"].includes(k))) throw Error("split_cell 仅接受 cell");
    if (rowspan === 1 && colspan === 1)
      throw Error("该格未合并。要将内容拆成两列，先用 insert_columns 插列，再用 set_cells 分别填写");
    for (let r = row; r < row + rowspan; r++) {
      for (let c = column; c < column + colspan; c++) {
        if (r === row && c === column) continue;
        const cell = blankCell(entry, c);
        matrix[r][c] = cell;
        selected.add(cell);
      }
    }
  } else {
    const rows = op.op === "insert_rows" || op.op === "delete_rows";
    const adding = op.op === "insert_rows" || op.op === "insert_columns";
    if (!rows && !adding && op.op !== "delete_columns") throw Error("未知表格结构操作");
    if (Object.keys(op).some(k => !["op","cell","count"].includes(k) && !(adding && k === "side")))
      throw Error("行列操作接受 cell、count，插入时还须指定 side 为 before 或 after");
    const count = op.count ?? 1;
    if (!Number.isSafeInteger(count) || count < 1) throw Error("count 须为正整数");
    const start = rows ? row : column, size = rows ? height : width;
    const at = adding && op.side === "after" ? start + (rows ? rowspan : colspan) : start;
    structuralEdit = {op:op.op,at:at + 1,count};
    if (adding) {
      if (!["before","after"].includes(op.side)) throw Error("插入位置 side 须为 before 或 after");
      if ((size + count) * (rows ? width : height) > maxTableSlots || count > 10000)
        throw Error("此次插入后表格过大，请减少 count");
      const sample = op.side === "before" ? at : at - 1;
      if (rows) addRows(grid, selected, entry.node.parentNode.parentNode, at, count, sample);
      else {
        updateColgroups(table, at, count, true, sample);
        addColumns(grid, selected, at, count, sample);
        columns.splice(at, 0, ...Array(count).fill(sample));
      }
    } else {
      if (start + count > size) throw Error("待删除的行或列超出表格范围");
      if (count === size) throw Error("必须保留至少一行和一列，无法用行列操作删除整张表");
      for (let i = start; i < start + count; i++) {
        const selectedBand = rows ? matrix[i].some(node => selected.has(node)) : matrix.some(line => selected.has(line[i]));
        if (!selectedBand) throw Error("每条待删除的行或列均须与选区相交，请缩小 count 或重新选中该范围");
      }
      if (rows) {
        grid.rows.splice(start, count).forEach(dom.detachNode);
        matrix.splice(start, count);
      } else {
        updateColgroups(table, start, count, false);
        for (const line of matrix) line.splice(start, count);
        columns.splice(start, count);
      }
    }
  }
  materialize(grid, selected, columns);
  return structuralEdit;
}
