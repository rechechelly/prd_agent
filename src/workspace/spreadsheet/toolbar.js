import { ui } from "../../i18n.js";
import { textMarks } from "../../editor/floating-toolbar";
import { installColorPicker } from "../../editor/color-picker";
import { optionPicker } from "./option-picker";
import { icon } from "../../icons";

export function control(parent, label, fn, symbol, text = label) {
  const button = document.createElement("button");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  if (symbol) button.innerHTML = icon(symbol);
  else button.textContent = text;
  button.onclick = fn;
  parent.append(button);
  return button;
}

export function syncMergeButton(button, target) {
  const merged = target?.merged === true;
  const label = merged ? ui("取消合并") : ui("合并单元格");
  button.textContent = button.title = button.ariaLabel = label;
  button.setAttribute("aria-pressed", String(merged));
  button.disabled = !target;
}

function group(parent, name, cls) {
  const el = document.createElement("div");
  el.className = cls;
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", name);
  parent.append(el);
  return el;
}

function row(parent) {
  const el = document.createElement("div");
  el.className = "ss-ribbon-row";
  parent.append(el);
  return el;
}

export function sheetColors(parent, applyStyle) {
  const refresh = installColorPicker(parent, colors => {
    const style = {};
    if ("textColor" in colors) style.color = colors.textColor;
    if ("backgroundColor" in colors) style.background = colors.backgroundColor;
    applyStyle(style);
  });
  return style => refresh(style && {
    textColor: new Set([style.color || ""]), backgroundColor: new Set([style.background || ""]),
  });
}

const sizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 48, 72];
const fonts = ["宋体", "微软雅黑", "等线", "黑体", "Arial", "Calibri", "Times New Roman", "Courier New"];
export function makeToolbar(el, actions, readOnly) {
  const refresh = [];
  let merge;
  if (!readOnly) {
    const text = group(el, ui("字体设置"), "ss-group ss-stack"),
      face = row(text),
      marks = row(text);
    const font = optionPicker(
      face,
      ui("字体"),
      fonts.map((f) => [f, ui(f)]),
      (fontFamily) => actions.style({ fontFamily }),
    );
    const size = optionPicker(
      face,
      ui("字号"),
      sizes.map((s) => [String(s), String(s)]),
      (value) => actions.style({ fontSize: Number(value) }),
    );
    for (const [sign, label] of [
      [1, ui("增大字号")],
      [-1, ui("减小字号")],
    ])
      control(
        face,
        label,
        () => actions.adjustStyle("fontSize", sign),
        null,
        sign === 1 ? "A⁺" : "A⁻",
      );
    refresh.push((style) => {
      font.value = style.fontFamily || "宋体";
      size.value = String(style.fontSize || 11);
    });
    for (const [key, label, symbol] of textMarks) {
      const b = control(marks, label, () => actions.toggle(key), null, symbol);
      b.className = "ss-" + key;
      refresh.push((style) => b.setAttribute("aria-pressed", !!style[key]));
    }
    optionPicker(
      marks,
      ui("边框"),
      [
        ["all", ui("所有框线")],
        ["outer", ui("外侧框线")],
        ["bottom", ui("下框线")],
        ["none", ui("无框线")],
      ],
      actions.border,
      {command: true},
    );
    refresh.push(sheetColors(marks, actions.style));
    control(marks, ui("清除格式"), () => actions.style(null), "erase");
    const alignment = group(el, ui("对齐方式"), "ss-group ss-stack"),
      vertical = row(alignment),
      horizontal = row(alignment);
    for (const [parent, key, values] of [
      [
        vertical,
        "vertical",
        [
          ["top", ui("顶端对齐"), "alignTop"],
          ["middle", ui("垂直居中"), "alignMiddle"],
          ["bottom", ui("底端对齐"), "alignBottom"],
        ],
      ],
      [
        horizontal,
        "align",
        [
          ["left", ui("左对齐"), "alignLeft"],
          ["center", ui("居中"), "alignCenter"],
          ["right", ui("右对齐"), "alignRight"],
          ["justify", ui("两端对齐"), "alignMixed"],
        ],
      ],
    ])
      for (const [value, label, glyph] of values) {
        const b = control(parent, label, () => actions.style({ [key]: value }), glyph);
        refresh.push((style) =>
          b.setAttribute("aria-pressed", (style[key] || (key === "vertical" ? "middle" : "")) === value),
        );
      }
    control(vertical, ui("减少缩进"), () => actions.adjustStyle("indent", -1), "outdent");
    control(vertical, ui("增加缩进"), () => actions.adjustStyle("indent", 1), "indent");
    const wrap = control(horizontal, ui("自动换行"), () => actions.toggle("wrap"), "wrap");
    refresh.push((style) => wrap.setAttribute("aria-pressed", !!style.wrap));
    merge = control(horizontal, ui("合并单元格"), actions.merge);
    merge.className = "ss-merge";
  }
  const data = group(el, ui("数据工具"), "ss-group ss-data-tools");
  function command(title, glyph, items, fn) {
    const { trigger } = optionPicker(data, title, items, fn, {command: true});
    trigger.classList.add("ss-ribbon-command");
    trigger.insertAdjacentHTML("afterbegin", icon(glyph));
  }
  function button(title, glyph, fn) {
    const b = control(data, title, fn, glyph);
    b.className = "ss-ribbon-command";
    const caption = document.createElement("span");
    caption.textContent = title;
    b.append(caption);
    return b;
  }
  if (!readOnly) button(ui("单元格格式"), "table", actions.format);
  const filter = button(ui("筛选"), "filter", actions.filter);
  if (!readOnly)
    command(
      ui("冻结"),
      "freeze",
      [
        ["row", ui("冻结首行")],
        ["column", ui("冻结首列")],
        ["cell", ui("冻结当前格上方和左侧")],
        ["none", ui("取消冻结")],
      ],
      actions.freeze,
    );
  if (!readOnly) button(ui("删除重复项"), "dedup", actions.deduplicate);
  return (style, filtered, target) => {
    for (const sync of refresh) sync(style);
    filter.setAttribute("aria-pressed", String(filtered));
    if (merge) syncMergeButton(merge, target);
  };
}
