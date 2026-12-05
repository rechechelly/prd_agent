import { translateFormula } from "../../../shared/workbook-formulas.mjs";
import { address, columnName, readAddress } from "./geometry";
import { rangeLabel } from "./ranges";
import { control } from "./toolbar";

function collect(sheet) {
  const entries = [];
  for (const [key, cell] of Object.entries(sheet.cells)) {
    entries.push({ ...readAddress(key), key, cell, used: cell.value != null || !!cell.formula });
  }
  return entries;
}

function extend(entries, source, vertical) {
  const region = { ...source };
  let moved;
  do {
    const rows = new Set(),
      columns = new Set();
    for (const { row, column, used } of entries) {
      if (!used) continue;
      if (column >= region.left && column <= region.right) rows.add(row);
      if (row >= region.top && row <= region.bottom) columns.add(column);
    }
    const before = rangeLabel(region);
    if (vertical) {
      while (rows.has(region.top - 1)) region.top--;
      while (rows.has(region.bottom + 1)) region.bottom++;
    }
    while (columns.has(region.left - 1)) region.left--;
    while (columns.has(region.right + 1)) region.right++;
    moved = before !== rangeLabel(region);
  } while (moved);
  return region;
}

function duplicatePlan(entries, sheet, geo, area, columns, header, value) {
  const groups = new Map();
  for (const entry of entries) {
    const { row, column } = entry;
    if (
      row < area.top + Number(header) ||
      row > area.bottom ||
      column < area.left ||
      column > area.right ||
      geo.hiddenRows.has(row) ||
      geo.rank(row) == null
    )
      continue;
    if (!groups.has(row)) groups.set(row, []);
    groups.get(row).push(entry);
  }
  const seen = new Set(),
    keep = [],
    rows = [...groups.keys()].sort((a, b) => a - b);
  for (const row of rows) {
    if (!groups.get(row).some((e) => e.used)) {
      keep.push(row);
      continue;
    }
    const signature = JSON.stringify(columns.map((c) => value(sheet.id, address(row, c))));
    if (!seen.has(signature)) {
      keep.push(row);
      seen.add(signature);
    }
  }
  return {
    removed: rows.length - keep.length,
    cells() {
      const cells = { ...sheet.cells };
      rows.forEach((dest, i) => {
        const source = keep[i];
        if (dest === source) return;
        for (const entry of groups.get(dest)) delete cells[entry.key];
        if (source == null) return;
        for (const { column, cell } of groups.get(source))
          cells[address(dest, column)] = cell.formula
            ? { ...cell, formula: translateFormula(cell.formula, dest - source, 0) }
            : cell;
      });
      return cells;
    },
  };
}

function option(parent, text, type, onChange) {
  const label = document.createElement("label"),
    input = document.createElement("input");
  input.type = type;
  input.onchange = onChange;
  label.append(input, document.createTextNode(text));
  parent.append(label);
  return input;
}

export function deduplicate(root, sheet, geo, source, value, apply) {
  const entries = collect(sheet);
  const single = source.left === source.right && source.top === source.bottom;
  const expanded = extend(entries, source, single);
  const dialog = document.createElement("dialog"),
    title = document.createElement("h3");
  const scope = document.createElement("fieldset"),
    keys = document.createElement("fieldset");
  const legend = document.createElement("legend"),
    status = document.createElement("output");
  const foot = document.createElement("div");
  const hasNeighbor = rangeLabel(expanded) !== rangeLabel(source);
  let area = hasNeighbor ? expanded : source,
    plan;
  dialog.className = "ss-dedup";
  dialog.setAttribute("aria-label", "删除重复项");
  title.textContent = "删除重复项";
  legend.textContent = "用哪些列判断重复";
  keys.append(legend);
  dialog.append(title);
  if (hasNeighbor) {
    const caption = document.createElement("legend");
    caption.textContent = "选择区域";
    scope.append(caption);
    for (const [name, rect] of [
      ["扩展选定区域", expanded],
      ["当前选定区域", source],
    ]) {
      const input = option(scope, name + " " + rangeLabel(rect), "radio", () => {
        area = rect;
        updateKeys();
      });
      input.name = "dedupScope";
      input.checked = rect === area;
    }
    dialog.append(scope);
  }
  const header = option(dialog, "首行为表头", "checkbox", refresh);
  header.checked =
    area.top === 0 ||
    (single &&
      [...Array(Math.min(16, area.right - area.left + 1))].some(
        (_, i) => typeof sheet.cells[address(area.top, area.left + i)]?.value === "string",
      ));
  dialog.append(keys, status, foot);
  control(foot, "取消", () => dialog.close());
  const confirm = control(foot, "删除重复项", () => {
    if (plan?.removed) apply(plan.cells());
    dialog.close();
  });
  function refresh() {
    const columns = [...keys.querySelectorAll("input:checked")].map((el) => Number(el.value));
    const merged = geo.merges.some(
      (m) => m.left <= area.right && m.right >= area.left && m.top <= area.bottom && m.bottom >= area.top,
    );
    plan =
      columns.length && !merged
        ? duplicatePlan(entries, sheet, geo, area, columns, header.checked, value)
        : null;
    status.textContent = !columns.length
      ? "请选择判重列"
      : merged
        ? "请先拆分区域内的合并单元格"
        : "保留首次出现的记录，将移除 " + plan.removed + " 条重复记录。";
    confirm.disabled = !plan?.removed;
  }
  function updateKeys() {
    keys.replaceChildren(legend);
    for (let c = area.left; c <= area.right; c++) {
      const name = String(value(sheet.id, address(area.top, c)) ?? "");
      const input = option(
        keys,
        columnName(c) + (header.checked && name ? " · " + name : ""),
        "checkbox",
        refresh,
      );
      input.value = c;
      input.checked = c >= source.left && c <= source.right;
    }
    refresh();
  }
  updateKeys();
  dialog.onclose = () => dialog.remove();
  root.append(dialog);
  dialog.showModal();
}
