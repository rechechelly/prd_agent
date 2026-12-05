import { optionPicker } from "./option-picker";
import { formatValue, numberFormat } from "./cell-format";
import { control } from "./toolbar";

const types = {
  general: ["常规", ["General"]],
  number: ["数值"],
  currency: ["货币"],
  accounting: ["会计专用"],
  date: ["日期", ["yyyy-mm-dd", 'yyyy"年"m"月"d"日"', "yyyy-mm", 'yyyy"年"m"月"', 'm"月"d"日"', "yyyy/m/d", "[$-804]dddd"]],
  time: ["时间", ["hh:mm", "hh:mm:ss", "h:mm AM/PM", "[h]:mm:ss"]],
  percent: ["百分比"],
  fraction: ["分数", ["# ?/?", "# ??/??", "# ???/???"]],
  scientific: ["科学记数", ["0.00E+00", "0.0E+00", "0E+00"]],
  text: ["文本", ["@"]],
  special: ["特殊", ["000000", "000-0000-0000"]],
  custom: ["自定义"],
};

export function formatDialog(root, style, value, date1904, apply) {
  const dialog = document.createElement("dialog");
  dialog.className = "ss-format-dialog";
  dialog.setAttribute("aria-label", "单元格格式");
  dialog.innerHTML = '<h3>单元格格式</h3><label>分类</label><section></section><label>示例<output></output></label><footer></footer>';
  const section = dialog.querySelector("section"),
    preview = dialog.querySelector("output"), foot = dialog.querySelector("footer");
  const current = numberFormat(style);
  let kind = style?.format, initial = current;
  const category = optionPicker(dialog.querySelector("label"), "分类",
    Object.entries(types).map(([key, [name]]) => [key, name]),
    () => { initial = null; section.oninput = null; render(); },
    { initial: types[kind] ? kind : Object.keys(types).find(k => types[k][1]?.includes(current)) || "custom" });
  let code = current;
  function update(next) {
    code = next;
    preview.textContent = formatValue(value, { numberFormat: next }, date1904);
  }
  function field(title, el) {
    const label = document.createElement("label");
    el.setAttribute("aria-label", title);
    label.append(title, el);
    section.append(label);
    return el;
  }
  function select(title, options, initial, change) {
    const label = document.createElement("label");
    label.textContent = title;
    section.append(label);
    return optionPicker(label, title, options, change, {initial});
  }
  function render() {
    section.replaceChildren();
    kind = category.value;
    const presets = types[kind][1];
    if (kind === "custom") {
      const input = field("格式代码", document.createElement("input"));
      input.maxLength = 255;
      input.value = initial || current;
      input.oninput = () => update(input.value);
      update(input.value);
    } else if (presets) {
      const sample = (date1904 ? 35495 : 36957) + 0.55;
      const options = presets.map(code => [code, kind === "date" || kind === "time" ?
        formatValue(sample, {numberFormat: code}, date1904) : code]);
      if (initial && !presets.includes(initial)) options.push([initial, initial]);
      if (options.length === 1) update(options[0][0]);
      else {
        const input = select("类型", options, initial, update);
        update(input.value);
      }
    } else {
      const digits = field("小数位数", document.createElement("input"));
      digits.type = "number"; digits.min = "0"; digits.max = "15";
      digits.value = String(initial ? (initial.match(/\.([0]+)/)?.[1].length || 0) : 2);
      const money = kind === "currency" || kind === "accounting";
      const symbols = ["¥", "$", "€", "£", ""];
      const symbol = money && select("货币符号", symbols.map(s => [s, s || "无"]), initial ? symbols.find(s => initial.includes(s)) : "¥", changed);
      const negative = kind !== "percent" && select("负数", [["minus", "负号"], ["parens", "括号"]], initial?.includes(";(") ? "parens" : "minus", changed);
      function changed() {
        const n = digits.valueAsNumber;
        if (!digits.validity.valid || !Number.isInteger(n)) return update("");
        const decimals = n ? "." + "0".repeat(n) : "";
        const prefix = symbol?.value ? '"' + symbol.value + '"' : "";
        const positive = prefix + (kind === "accounting" ? '* ' : '') + (kind === "percent" ? "0" : "#,##0") + decimals + (kind === "percent" ? "%" : "");
        update(negative?.value === "parens" ? positive + ";(" + positive + ")" : positive);
      }
      section.oninput = changed;
      changed();
      if (initial) update(initial);
    }
  }
  control(foot, "取消", () => dialog.close());
  control(foot, "确定", () => {
    const invalid = dialog.querySelector(":invalid");
    if (invalid) return invalid.reportValidity();
    if (!code) return;
    dialog.close();
    apply({format:kind, numberFormat:code === "General" ? "" : code});
  });
  render();
  const grid = root.querySelector(".ss-grid");
  // Keep a visible strip of the sheet available even when the active range fills the viewport.
  function reserveMenuSpace() {
    const list = dialog.querySelector(":popover-open");
    if (!list) { grid.style.removeProperty("margin-top"); return; }
    const menu = list.getBoundingClientRect(), viewport = grid.getBoundingClientRect();
    const previous = parseFloat(grid.style.marginTop) || 0;
    const overlaps = [...grid.querySelectorAll(".ss-outline")].some(el => {
      const r = el.getBoundingClientRect();
      return Math.max(r.left, viewport.left) < menu.right && Math.min(r.right, viewport.right) > menu.left &&
        Math.max(r.top, viewport.top) < menu.bottom && Math.min(r.bottom, viewport.bottom) > menu.top;
    });
    if (!previous && !overlaps) return;
    const available = viewport.bottom - menu.top - 48;
    if (available > 24 && menu.height > available) list.style.maxHeight = available + "px";
    grid.style.marginTop = Math.max(0, list.getBoundingClientRect().bottom + 3 - viewport.top + previous) + "px";
  }
  let frame;
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(reserveMenuSpace);
  });
  dialog.addEventListener("toggle", reserveMenuSpace, true);
  resize.observe(root);
  dialog.onclose = () => {
    resize.disconnect();
    cancelAnimationFrame(frame);
    grid.style.removeProperty("margin-top");
    dialog.remove();
  };
  root.append(dialog);
  dialog.showModal();
}
