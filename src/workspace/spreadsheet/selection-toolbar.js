import { control } from "./toolbar";
import { rangeLabel } from "./ranges";

export function selectionToolbar(root, actions) {
  const bar = document.createElement("div");
  bar.className = "ss-selection-tools";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "选区工具");
  bar.hidden = true;
  root.append(bar);
  function show(point, axis, area, canMerge, canUnmerge, canRestore) {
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
    const format = document.createElement("select");
    format.setAttribute("aria-label", "单元格格式");
    for (const [id, label] of [
      ["", "格式"],
      ["general", "常规"],
      ["number", "数值"],
      ["currency", "货币"],
      ["percent", "百分比"],
    ])
      format.add(new Option(label, id));
    format.onchange = () => {
      if (format.value) actions.style({ format: format.value, numberFormat: "" });
    };
    bar.append(format);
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
    const bounds = root.getBoundingClientRect();
    const left = Math.max(4, Math.min(point.x - bounds.left, bounds.width - bar.offsetWidth - 4));
    const top = point.y - bounds.top - bar.offsetHeight - 14;
    bar.style.left = left + "px";
    bar.style.top = Math.max(2, top) + "px";
  }
  return {
    show,
    hide: () => {
      bar.hidden = true;
    },
    contains: (el) => bar.contains(el),
  };
}
