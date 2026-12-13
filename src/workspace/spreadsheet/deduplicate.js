import { ui } from "../../i18n.js";
import { translateFormula } from "../../../shared/workbook-formulas.mjs";
import { address, readAddress } from "./geometry";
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

export function deduplicate(root, sheet, geo, source, value, apply) {
  const entries = collect(sheet);
  const expanded = extend(entries, source, source.top === source.bottom);
  const columns = Array.from({ length: source.right - source.left + 1 }, (_, i) => source.left + i);
  const choices = [[ui("当前选定区域"), source]];
  if (rangeLabel(expanded) !== rangeLabel(source)) choices.unshift([ui("扩展选定区域"), expanded]);
  const dialog = document.createElement("dialog");
  dialog.className = "ss-dedup";
  dialog.setAttribute("aria-label", ui("删除重复项"));
  dialog.innerHTML = `<h3>${ui("删除重复项")}</h3><fieldset aria-label='${ui("选择区域")}'></fieldset><output hidden></output><div></div>`;
  const scope = dialog.querySelector("fieldset"), status = dialog.querySelector("output"), foot = dialog.lastElementChild;
  let area = choices[0][1];
  for (const [label, rect] of choices) {
    const item = document.createElement("label"), radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "scope";
    radio.checked = rect === area;
    item.title = rangeLabel(rect);
    radio.onchange = () => { area = rect; status.hidden = true; };
    item.append(radio, label);
    scope.append(item);
  }
  control(foot, ui("取消"), () => dialog.close());
  control(foot, ui("删除重复项"), () => {
    if (geo.merges.some(m => m.left <= area.right && m.right >= area.left && m.top <= area.bottom && m.bottom >= area.top)) {
      status.textContent = ui("请先拆分区域内的合并单元格");
    } else {
      const header = area.top + 1 === geo.filterHeaderRow;
      const plan = duplicatePlan(entries, sheet, geo, area, columns, header, value);
      if (plan.removed) {
        apply(plan.cells());
        dialog.close();
        return;
      }
      status.textContent = ui("所选区域没有重复项");
    }
    status.hidden = false;
  });
  dialog.onclose = () => dialog.remove();
  root.append(dialog);
  dialog.showModal();
}
