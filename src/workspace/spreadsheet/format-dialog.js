import { ui } from "../../i18n.js";
import { optionPicker } from "./option-picker";
import { formatValue, numberFormat } from "./cell-format";
import { control } from "./toolbar";

const types = {
  general: [ui("常规"), ["General"]],
  number: [ui("数值")],
  currency: [ui("货币")],
  accounting: [ui("会计专用")],
  date: [ui("日期"), ["yyyy-mm-dd", 'yyyy"年"m"月"d"日"', "yyyy-mm", 'yyyy"年"m"月"', 'm"月"d"日"', "yyyy/m/d", "[$-804]dddd"]],
  time: [ui("时间"), ["hh:mm", "hh:mm:ss", "h:mm AM/PM", "[h]:mm:ss"]],
  percent: [ui("百分比")],
  fraction: [ui("分数"), ["# ?/?", "# ??/??", "# ???/???"]],
  scientific: [ui("科学记数"), ["0.00E+00", "0.0E+00", "0E+00"]],
  text: [ui("文本"), ["@"]],
  special: [ui("特殊"), ["000000", "000-0000-0000"]],
  custom: [ui("自定义")],
};

export function formatDialog(root, style, value, date1904, apply) {
  const dialog = document.createElement("dialog");
  dialog.className = "ss-format-dialog";
  dialog.setAttribute("aria-label", ui("单元格格式"));
  dialog.innerHTML = `<h3>${ui("单元格格式")}</h3><label>${ui("分类")}</label><section></section><label>${ui("示例")}<output></output></label><footer></footer>`;
  const section = dialog.querySelector("section"),
    preview = dialog.querySelector("output"), foot = dialog.querySelector("footer");
  const current = numberFormat(style);
  let kind = style?.format, initial = current;
  const category = optionPicker(dialog.querySelector("label"), ui("分类"),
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
      const input = field(ui("格式代码"), document.createElement("input"));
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
        const input = select(ui("类型"), options, initial, update);
        update(input.value);
      }
    } else {
      const digits = field(ui("小数位数"), document.createElement("input"));
      digits.type = "number"; digits.min = "0"; digits.max = "15";
      digits.value = String(initial ? (initial.match(/\.([0]+)/)?.[1].length || 0) : 2);
      const money = kind === "currency" || kind === "accounting";
      const symbols = ["¥", "$", "€", "£", ""];
      const symbol = money && select(ui("货币符号"), symbols.map(s => [s, s || ui("无")]), initial ? symbols.find(s => initial.includes(s)) : "¥", changed);
      const negative = kind !== "percent" && select(ui("负数"), [["minus", ui("负号")], ["parens", ui("括号")]], initial?.includes(";(") ? "parens" : "minus", changed);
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
  control(foot, ui("取消"), () => dialog.close());
  control(foot, ui("确定"), () => {
    const invalid = dialog.querySelector(":invalid");
    if (invalid) return invalid.reportValidity();
    if (!code) return;
    dialog.close();
    apply({format:kind, numberFormat:code === "General" ? "" : code});
  });
  render();
  dialog.onclose = () => dialog.remove();
  root.append(dialog);
  dialog.showModal();
}
