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

function choice(parent, title, items, action, command = false) {
  const select = document.createElement("select");
  select.title = title;
  select.setAttribute("aria-label", title);
  if (command) select.add(new Option(title, ""));
  for (const [value, label] of items) select.add(new Option(label, value));
  select.onchange = () => {
    const value = select.value;
    if (command) select.value = "";
    action(value);
  };
  parent.append(select);
  return select;
}

function colorControl(parent, label, glyph, value, action) {
  const wrap = document.createElement("label"),
    input = document.createElement("input");
  wrap.className = "ss-color";
  wrap.title = label;
  wrap.innerHTML = icon(glyph);
  input.type = "color";
  input.value = value;
  input.setAttribute("aria-label", label);
  input.onchange = () => action(input.value);
  wrap.append(input);
  parent.append(wrap);
  return (color) => {
    input.value = /^#[0-9a-f]{6}$/i.test(color) ? color : value;
    wrap.style.setProperty("--swatch", input.value);
  };
}

const sizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 48, 72];
const fonts = ["宋体", "微软雅黑", "等线", "黑体", "Arial", "Calibri", "Times New Roman", "Courier New"];
function reflect(select, value) {
  if (![...select.options].some((o) => o.value === value)) select.add(new Option(value, value));
  select.value = value;
}

export function makeToolbar(el, actions, readOnly) {
  const refresh = [];
  if (!readOnly) {
    const text = group(el, "字体设置", "ss-group ss-stack"),
      face = row(text),
      marks = row(text);
    const font = choice(
      face,
      "字体",
      fonts.map((f) => [f, f]),
      (fontFamily) => actions.style({ fontFamily }),
    );
    const size = choice(
      face,
      "字号",
      sizes.map((s) => [s, s]),
      (value) => actions.style({ fontSize: Number(value) }),
    );
    for (const [sign, label] of [
      [1, "增大字号"],
      [-1, "减小字号"],
    ])
      control(
        face,
        label,
        () => actions.style({ fontSize: Math.min(409, Math.max(1, Number(size.value) + sign)) }),
        null,
        sign === 1 ? "A⁺" : "A⁻",
      );
    refresh.push((style) => {
      reflect(font, style.fontFamily || "宋体");
      reflect(size, String(style.fontSize || 11));
    });
    for (const [key, label, symbol] of [
      ["bold", "加粗", "B"],
      ["italic", "斜体", "I"],
      ["underline", "下划线", "U"],
      ["strike", "删除线", "S"],
    ]) {
      const b = control(marks, label, () => actions.toggle(key), null, symbol);
      b.className = "ss-" + key;
      refresh.push((style) => b.setAttribute("aria-pressed", !!style[key]));
    }
    choice(
      marks,
      "边框",
      [
        ["all", "所有框线"],
        ["outer", "外侧框线"],
        ["bottom", "下框线"],
        ["none", "无框线"],
      ],
      actions.border,
      true,
    );
    for (const [key, label, glyph, initial] of [
      ["background", "填充颜色", "paint", "#fff29b"],
      ["color", "字体颜色", "fontColor", "#242333"],
    ]) {
      const sync = colorControl(marks, label, glyph, initial, (v) => actions.style({ [key]: v }));
      refresh.push((style) => sync(style[key]));
    }
    control(marks, "清除格式", () => actions.style(null), "erase");
    const alignment = group(el, "对齐方式", "ss-group ss-stack"),
      vertical = row(alignment),
      horizontal = row(alignment);
    for (const [parent, key, values] of [
      [
        vertical,
        "vertical",
        [
          ["top", "顶端对齐", "alignTop"],
          ["middle", "垂直居中", "alignMiddle"],
          ["bottom", "底端对齐", "alignBottom"],
        ],
      ],
      [
        horizontal,
        "align",
        [
          ["left", "左对齐", "alignLeft"],
          ["center", "居中", "alignCenter"],
          ["right", "右对齐", "alignRight"],
          ["justify", "两端对齐", "alignMixed"],
        ],
      ],
    ])
      for (const [value, label, glyph] of values) {
        const b = control(parent, label, () => actions.style({ [key]: value }), glyph);
        refresh.push((style) =>
          b.setAttribute("aria-pressed", (style[key] || (key === "vertical" ? "middle" : "")) === value),
        );
      }
    control(vertical, "减少缩进", () => actions.indent(-1), "outdent");
    control(vertical, "增加缩进", () => actions.indent(1), "indent");
    const wrap = control(horizontal, "自动换行", () => actions.toggle("wrap"), "wrap");
    refresh.push((style) => wrap.setAttribute("aria-pressed", !!style.wrap));
    choice(
      horizontal,
      "合并",
      [
        ["merge", "合并单元格"],
        ["split", "取消合并"],
      ],
      actions.merge,
      true,
    );
  }
  const data = group(el, "数据工具", "ss-group ss-data-tools");
  function command(title, glyph, items, fn) {
    const label = document.createElement("label");
    label.className = "ss-ribbon-command";
    label.innerHTML = icon(glyph);
    data.append(label);
    choice(label, title, items, fn, true);
  }
  function button(title, glyph, fn) {
    const b = control(data, title, fn, glyph);
    b.className = "ss-ribbon-command";
    const caption = document.createElement("span");
    caption.textContent = title;
    b.append(caption);
    return b;
  }
  if (!readOnly) {
    command(
      "填充",
      "fillCells",
      [
        ["down", "向下填充"],
        ["right", "向右填充"],
      ],
      actions.fill,
    );
    command(
      "求和",
      "sum",
      [
        ["SUM", "求和"],
        ["AVERAGE", "平均值"],
        ["COUNT", "计数"],
        ["MAX", "最大值"],
        ["MIN", "最小值"],
      ],
      actions.summary,
    );
    command(
      "排序",
      "sort",
      [
        ["asc", "按当前列升序"],
        ["desc", "按当前列降序"],
      ],
      actions.sort,
    );
  }
  const filter = button("筛选", "filter", actions.filter);
  if (!readOnly)
    command(
      "冻结",
      "freeze",
      [
        ["row", "冻结首行"],
        ["column", "冻结首列"],
        ["cell", "冻结当前格上方和左侧"],
        ["none", "取消冻结"],
      ],
      actions.freeze,
    );
  if (!readOnly) button("删除重复项", "dedup", actions.deduplicate);
  button("查找", "search", actions.find);
  return (style, filtered) => {
    for (const sync of refresh) sync(style);
    filter.setAttribute("aria-pressed", String(filtered));
  };
}
