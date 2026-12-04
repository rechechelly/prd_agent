import { icon } from "../../icons";

function group(host) {
  const part = document.createElement("div");
  part.className = "ss-group";
  host.append(part);
  return part;
}
export function control(parent, label, fn, symbol, text = label) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  if (symbol) btn.innerHTML = icon(symbol);
  else btn.textContent = text;
  btn.addEventListener("click", fn);
  parent.append(btn);
  return btn;
}
function dropdown(parent, title, items, action) {
  const select = document.createElement("select");
  select.setAttribute("aria-label", title);
  select.title = title;
  if (title) select.add(new Option(title, ""));
  for (const [value, label] of items) select.add(new Option(label, value));
  select.onchange = () => {
    const value = select.value;
    select.value = "";
    if (value) action(value);
  };
  parent.append(select);
  return select;
}
export function makeToolbar(el, actions, readOnly, askAgent) {
  const marks = new Map();
  let undo, redo, format, align;
  if (!readOnly) {
    const history = group(el);
    undo = control(history, "撤销", actions.undo, "undo");
    redo = control(history, "重做", actions.redo, "undo");
    redo.className = "ss-redo";
    const fonts = group(el);
    for (const [name, label, symbol] of [
      ["bold", "加粗", "B"],
      ["italic", "斜体", "I"],
      ["underline", "下划线", "U"],
      ["strike", "删除线", "S"],
    ]) {
      const btn = control(fonts, label, () => actions.toggle(name), null, symbol);
      btn.className = "ss-" + name;
      marks.set(name, btn);
    }
    for (const [key, label, tag, init] of [
      ["color", "文字颜色", "A", "#282634"],
      ["background", "填充颜色", "▦", "#efeafa"],
    ]) {
      const wrap = document.createElement("label");
      wrap.className = "ss-color";
      wrap.title = label;
      const glyph = document.createElement("span");
      glyph.textContent = tag;
      const input = document.createElement("input");
      input.type = "color";
      input.setAttribute("aria-label", label);
      input.value = init;
      glyph.style.borderColor = init;
      input.oninput = () => {
        glyph.style.borderColor = input.value;
      };
      input.onchange = () => actions.style({ [key]: input.value });
      wrap.append(glyph, input);
      fonts.append(wrap);
    }
    const appearance = group(el);
    align = dropdown(
      appearance,
      "对齐",
      [
        ["left", "左对齐"],
        ["center", "居中"],
        ["right", "右对齐"],
      ],
      (value) => actions.style({ align: value }),
    );
    format = dropdown(
      appearance,
      "格式",
      [
        ["general", "常规"],
        ["number", "数值"],
        ["currency", "货币"],
        ["percent", "百分比"],
      ],
      (value) => actions.style({ format: value, numberFormat: "" }),
    );
    const data = group(el);
    dropdown(
      data,
      "行列",
      [
        ["insert_rows", "在上方插入行"],
        ["insert_columns", "在左侧插入列"],
        ["delete_rows", "删除选中行"],
        ["delete_columns", "删除选中列"],
      ],
      actions.structure,
    );
    dropdown(
      data,
      "填充",
      [
        ["down", "向下填充"],
        ["right", "向右填充"],
      ],
      actions.fill,
    );
  }
  const tools = group(el);
  const filter = control(tools, "按当前列筛选", actions.filter, null, "筛选");
  if (askAgent) control(tools, "询问 Agent", askAgent, "chat");
  return (style, canUndo, canRedo, filtered) => {
    for (const [key, btn] of marks) btn.setAttribute("aria-pressed", String(!!style[key]));
    if (undo) undo.disabled = !canUndo;
    if (redo) redo.disabled = !canRedo;
    if (align) align.value = style.align || "";
    if (format) format.value = style.format || "";
    filter.setAttribute("aria-pressed", String(filtered));
  };
}
