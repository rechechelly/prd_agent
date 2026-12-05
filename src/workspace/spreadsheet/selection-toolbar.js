import { control } from "./toolbar";
import { placeTableToolbar } from "../../editor/floating-toolbar";
import { rangeLabel } from "./ranges";

export function selectionToolbar(root, actions) {
  const bar = document.createElement("div");
  bar.className = "ss-selection-tools";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "选区工具");
  bar.hidden = true;
  const grid = root.querySelector(".ss-grid");
  grid.after(bar);
  function show(axis, area, canMerge, canUnmerge, canRestore) {
    bar.replaceChildren();
    bar.hidden = false;
    if (axis) {
      const rows = axis === "row",
        unit = rows ? "行" : "列";
      const count = document.createElement("input");
      count.type = "number";
      count.min = "1";
      count.step = "1";
      count.value = String(rows ? area.bottom - area.top + 1 : area.right - area.left + 1);
      count.setAttribute("aria-label", "插入" + unit + "数");
      bar.append(count);
      for (const [side, label] of [
        ["before", rows ? "上" : "左"],
        ["after", rows ? "下" : "右"],
      ]) {
        control(bar, "向" + label + "插入" + unit, () => {
          if (count.reportValidity() && Number.isSafeInteger(count.valueAsNumber) && count.valueAsNumber > 0)
            actions.structure("insert_" + (rows ? "rows" : "columns"), side, count.valueAsNumber);
        });
      }
      control(bar, "删除选中" + unit, () => actions.structure("delete_" + (rows ? "rows" : "columns")));
      control(bar, "隐藏" + unit, () => actions.visibility(false));
      control(bar, "取消隐藏" + unit, () => actions.visibility(true)).disabled = !canRestore;
    } else {
      control(bar, canUnmerge ? "取消合并" : "合并单元格", actions.merge).disabled = !(canMerge || canUnmerge);
    }
    if (actions.ask) control(bar, "问 Agent", actions.ask);
    control(bar, "单元格格式", actions.format, null, "格式");
    control(bar, "复制", actions.copy, "copy");
    const paste = document.createElement("select");
    paste.setAttribute("aria-label", "选择粘贴方式");
    for (const [id, label] of [
      ["", "粘贴"],
      ["values", "粘贴为数值"],
      ["formulas", "粘贴为公式"],
    ])
      paste.add(new Option(label, id));
    paste.onchange = () => {
      const mode = paste.value;
      paste.value = "";
      if (mode) actions.paste(mode);
    };
    bar.append(paste);
    control(bar, "清空内容", actions.clear);
    bar.title = rangeLabel(area);
  }
  function position() {
    if (bar.hidden) return;
    const bounds = grid.getBoundingClientRect();
    let rect;
    for (const cell of grid.querySelectorAll('.ss-cell[aria-selected="true"]')) {
      const r = cell.getBoundingClientRect();
      if (r.bottom <= bounds.top || r.top >= bounds.bottom || r.right <= bounds.left || r.left >= bounds.right) continue;
      rect = rect ? { left: Math.min(rect.left, r.left), top: Math.min(rect.top, r.top),
        right: Math.max(rect.right, r.right), bottom: Math.max(rect.bottom, r.bottom) } : r;
    }
    placeTableToolbar(bar, rect, bounds);
  }
  return {
    show,
    position,
    hide: () => {
      bar.hidden = true;
    },
    contains: (el) => bar.contains(el),
  };
}
