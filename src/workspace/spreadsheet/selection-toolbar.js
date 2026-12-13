import { english, ui } from "../../i18n.js";
import { optionPicker } from "./option-picker";
import { control, sheetColors, syncMergeButton } from "./toolbar";
import { placeTableToolbar, textMarks } from "../../editor/floating-toolbar";
import { rangeLabel } from "./ranges";

export function selectionToolbar(root, actions) {
  const bar = document.createElement("div");
  bar.className = "textSelectionBar cellToolbar ss-selection-tools";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", ui("选区工具"));
  bar.hidden = true;
  const grid = root.querySelector(".ss-grid");
  grid.before(bar);
  const structure = document.createElement("span");
  structure.className = "ss-structure-tools";
  bar.append(structure);
  const merge = control(structure, ui("合并单元格"), actions.merge);
  const marks = [];
  for (const [key, label, symbol] of textMarks) {
    const mark = control(bar, label, () => actions.toggle(key), null, symbol);
    mark.dataset.mark = key;
    marks.push(mark);
  }
  const refreshColors = sheetColors(bar, actions.style);
  control(bar, ui("单元格格式"), actions.format, null, ui("格式"));
  control(bar, ui("复制"), actions.copy, "copy");
  optionPicker(bar, ui("粘贴"), [["values", ui("粘贴为数值")], ["formulas", ui("粘贴为公式")]], actions.paste, {command: true});
  control(bar, ui("清空内容"), actions.clear);
  if (actions.ask) control(bar, ui("问 Agent"), actions.ask);
  function refresh(style, target) {
    if (bar.hidden) return;
    for (const mark of marks) mark.setAttribute("aria-pressed", !!style[mark.dataset.mark]);
    refreshColors(style);
    if (structure.contains(merge)) syncMergeButton(merge, target);
  }
  let requested = false;
  function show(axis, area, canRestore, hasHiddenRows) {
    requested = true;
    structure.replaceChildren();
    // Measure the toolbar with its new controls, then reveal it with the freshly drawn selection.
    bar.style.visibility = "hidden";
    bar.hidden = false;
    if (axis) {
      const rows = axis === "row",
        unit = rows ? ui("行") : ui("列");
      const count = document.createElement("input");
      count.type = "number";
      count.min = "1";
      count.step = "1";
      count.value = String(rows ? area.bottom - area.top + 1 : area.right - area.left + 1);
      count.setAttribute("aria-label", ui("插入") + unit + ui("数"));
      structure.append(count);
      for (const [side, label] of [
        ["before", rows ? ui("上") : ui("左")],
        ["after", rows ? ui("下") : ui("右")],
      ]) {
        control(structure, english ? "Insert " + label : "向" + label + "插入" + unit, () => {
          if (count.reportValidity() && Number.isSafeInteger(count.valueAsNumber) && count.valueAsNumber > 0)
            actions.structure("insert_" + (rows ? "rows" : "columns"), side, count.valueAsNumber);
        });
      }
      control(structure, ui("删除选中") + unit, () => actions.structure("delete_" + (rows ? "rows" : "columns")));
      control(structure, ui("隐藏") + unit, () => actions.visibility(false));
      control(structure, ui("取消隐藏") + unit, () => actions.visibility(true)).disabled = !canRestore;
      if (rows && hasHiddenRows) control(structure, ui("显示所有隐藏行"), actions.revealAllRows);
    } else structure.append(merge);
    bar.title = rangeLabel(area);
  }
  function placeOverflow(rect, {left, right, top, bottom}, gap) {
    // A full column leaves room beside it for a wrapped toolbar.
    const spaceLeft = rect.left - left - 2 * gap, spaceRight = right - rect.right - 2 * gap;
    const sideWidth = Math.max(spaceLeft, spaceRight);
    if (sideWidth >= 120 && bottom - top >= 40 + 2 * gap) {
      bar.style.maxWidth = sideWidth + "px";
      bar.style.maxHeight = bottom - top - 2 * gap + "px";
      const x = spaceRight >= spaceLeft ? rect.right + gap : rect.left - bar.offsetWidth - gap;
      const y = Math.max(top + gap, Math.min(rect.top, bottom - bar.offsetHeight - gap));
      return [x, y];
    }
    // When the selection fills the viewport, use the existing space above the grid.
    const chromeTop = Math.max(0, root.getBoundingClientRect().top);
    bar.style.maxHeight = Math.max(1, top - chromeTop - gap) + "px";
    return [left + gap, top - bar.offsetHeight - gap];
  }
  function position() {
    if (!requested) return;
    const bounds = grid.getBoundingClientRect();
    let rect;
    for (const cell of grid.querySelectorAll('.ss-cell[aria-selected="true"]')) {
      const r = cell.getBoundingClientRect();
      if (r.bottom <= bounds.top || r.top >= bounds.bottom || r.right <= bounds.left || r.left >= bounds.right) continue;
      rect = rect ? { left: Math.min(rect.left, r.left), top: Math.min(rect.top, r.top),
        right: Math.max(rect.right, r.right), bottom: Math.max(rect.bottom, r.bottom) } : r;
    }
    if (rect) {
      placeTableToolbar(bar, rect, bounds, placeOverflow);
      bar.style.visibility = "";
    } else bar.hidden = true;
  }
  function hide() {
    requested = false;
    for (const panel of bar.querySelectorAll(":popover-open")) panel.hidePopover();
    bar.hidden = true;
  }
  return {
    show,
    position,
    refresh,
    hide,
    contains: (el) => bar.contains(el),
  };
}
