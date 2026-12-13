import { ui } from "../i18n.js";
import { toolbarButton as button } from "./floating-toolbar";
import { installToolbarPopover, placeToolbarPopover } from "./toolbar-popover";

const fontColors = [
  [ui("黑色"), "#1f2329"], [ui("灰色"), "#8e959e", "#626977"], [ui("红色"), "#d83931", "#b42318"],
  [ui("橙色"), "#de7802", "#ad5000"], [ui("黄色"), "#dc9b02"], [ui("绿色"), "#2da021", "#157347"],
  [ui("蓝色"), "#245bdb", "#175ac2"], [ui("紫色"), "#6424d0", "#7145a4"],
];
const backgrounds = [
  [ui("无"), ""], [ui("淡灰"), "#f2f3f5"], [ui("浅红"), "#fbbfbc"], [ui("浅橙"), "#ffddb7"],
  [ui("浅黄"), "#fff897"], [ui("浅绿"), "#c6f1c1"], [ui("浅蓝"), "#cfdcfe"], [ui("浅紫"), "#dcc9fc"],
  [ui("浅灰"), "#e5e7e8"], [ui("灰色"), "#bbbfc4"], [ui("红色"), "#f76964"], [ui("橙色"), "#ffa53d"],
  [ui("黄色"), "#ffe928"], [ui("绿色"), "#62d257"], [ui("蓝色"), "#a3bdfe"], [ui("紫色"), "#c6a9fa"],
];

export function installColorPicker(bar, applyColors) {
  const trigger = button(ui("字体和背景颜色"), "A");
  trigger.className = "colorPickerTrigger";
  const panel = document.createElement("div");
  panel.className = "colorPalette";
  panel.setAttribute("role", "dialog");
  panel.ariaLabel = trigger.ariaLabel;
  trigger.setAttribute("aria-haspopup", "dialog");
  bar.append(trigger, panel);

  const swatches = [];
  const cssColor = document.createElement("span").style;
  function normalize(value) {
    cssColor.color = "";
    cssColor.color = value;
    return cssColor.color;
  }
  function apply(colors) {
    panel.hidePopover();
    applyColors(colors);
  }
  function group(label, mark, palette) {
    const heading = document.createElement("b"), grid = document.createElement("div");
    heading.textContent = label;
    grid.className = "swatchGrid";
    grid.setAttribute("role", "group");
    grid.ariaLabel = label;
    for (const [name, hex, legacy] of palette) {
      const font = mark === "textColor", color = normalize(hex);
      const item = button(label + " · " + name, font ? "A" : "", () => apply({ [mark]: hex }));
      item.className = font ? "fontSwatch" : color ? "backgroundSwatch" : "clearSwatch";
      item.style.setProperty("--swatch", color);
      grid.append(item);
      swatches.push({ item, mark, color, legacy: legacy && normalize(legacy) });
    }
    panel.append(heading, grid);
  }
  group(ui("字体颜色"), "textColor", fontColors);
  group(ui("背景颜色"), "backgroundColor", backgrounds);
  const reset = button(ui("恢复默认"), ui("恢复默认"), () => apply({ textColor: "", backgroundColor: "" }));
  reset.className = "resetColors";
  panel.append(reset);

  installToolbarPopover(panel, trigger, () => panel.querySelector('[aria-pressed="true"]') || swatches[0].item);
  return function refresh(values) {
    if (!values) {
      if (panel.matches(":popover-open")) panel.hidePopover();
      return;
    }
    const {textColor: fonts, backgroundColor: fills} = values;
    trigger.disabled = fonts.size === 0 && fills.size === 0;
    const [font] = fonts, [fill] = fills;
    trigger.style.color = fonts.size === 1 && font ? font : "";
    const selected = {
      textColor: fonts.size === 1 ? normalize(font || "") || swatches[0].color : null,
      backgroundColor: fills.size === 1 ? normalize(fill || "") : null,
    };
    for (const { item, mark, color, legacy } of swatches) {
      const value = selected[mark];
      item.setAttribute("aria-pressed", value === color || (legacy != null && value === legacy));
    }
    if (panel.matches(":popover-open")) placeToolbarPopover(panel, trigger);
  };
}
