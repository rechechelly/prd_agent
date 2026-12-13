import { ui } from "../i18n.js";
import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { selectedRect } from "@tiptap/pm/tables";
import { icon } from "../shared";
import { installToolbarPopover, placeToolbarPopover } from "./toolbar-popover";

const axes = [
  { attr: "align", label: ui("水平对齐"), options: [
    ["left", ui("左对齐"), "alignLeft"], ["center", ui("居中对齐"), "alignCenter"], ["right", ui("右对齐"), "alignRight"],
  ] },
  { attr: "cellVerticalAlign", label: ui("垂直对齐"), options: [
    ["top", ui("顶部对齐"), "alignTop"], ["middle", ui("垂直居中"), "alignMiddle"], ["bottom", ui("底部对齐"), "alignBottom"],
  ] },
];

export const CellAlignment = Extension.create({
  name: "cellAlignment",
  addGlobalAttributes() {
    // TableKit owns horizontal alignment, including the align attribute on Office clipboard cells.
    return [{types: ["tableCell", "tableHeader"], attributes: {
      cellVerticalAlign: {
        default: null,
        parseHTML(el) {
          const value = el.style.verticalAlign || el.getAttribute("valign");
          return axes[1].options.some(([key]) => key === value) ? value : null;
        },
        renderHTML: attrs => attrs.cellVerticalAlign ? {style: "vertical-align:" + attrs.cellVerticalAlign} : {},
      },
    }}];
  },
});

export function installAlignmentMenu(bar, editor, button) {
  const trigger = button(ui("单元格对齐方式"), "");
  trigger.className = "cellAlignTrigger";
  trigger.setAttribute("aria-haspopup", "menu");
  const panel = document.createElement("div");
  panel.className = "cellAlignMenu";
  panel.setAttribute("role", "menu");
  panel.ariaLabel = trigger.ariaLabel;
  bar.append(trigger, panel);

  function apply(attr, value) {
    const rect = selectedRect(editor.state);
    const tr = closeHistory(editor.state.tr);
    for (const offset of rect.map.cellsInRect(rect)) {
      const pos = rect.tableStart + offset, cell = tr.doc.nodeAt(pos);
      if (cell.attrs[attr] !== value) tr.setNodeMarkup(pos, undefined, {...cell.attrs, [attr]: value});
    }
    panel.hidePopover();
    if (tr.docChanged) editor.view.dispatch(tr);
    editor.view.focus();
  }
  const items = [];
  for (const axis of axes) {
    const group = document.createElement("div");
    group.setAttribute("role", "group");
    group.ariaLabel = axis.label;
    for (const [value, label, glyph] of axis.options) {
      const item = button(label, "", () => apply(axis.attr, value));
      item.setAttribute("role", "menuitemradio");
      item.tabIndex = -1;
      item.innerHTML = icon(glyph) + "<span>" + label + "</span>" + icon("check");
      items.push({item, attr:axis.attr, value});
      group.append(item);
    }
    panel.append(group);
  }
  installToolbarPopover(panel, trigger, () => panel.querySelector('[aria-checked="true"]') || items[0].item);
  panel.onkeydown = event => {
    const at = items.findIndex(({item}) => item === event.target);
    let next;
    switch (event.key) {
      case "ArrowDown": next = (at + 1) % items.length; break;
      case "ArrowUp": next = (at + items.length - 1) % items.length; break;
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    items[next].item.focus({preventScroll:true});
  };
  return function refresh(rect, offsets) {
    if (bar.hidden || !rect) {
      if (panel.matches(":popover-open")) panel.hidePopover();
      return;
    }
    const active = {};
    for (const axis of axes) {
      const values = new Set();
      for (const offset of offsets) {
        const cell = rect.table.nodeAt(offset);
        const initial = axis.attr === "align" && cell.type.spec.tableRole === "header_cell" ? "center" : axis.options[0][0];
        values.add(cell.attrs[axis.attr] || initial);
        if (values.size > 1) break;
      }
      if (values.size === 1) active[axis.attr] = [...values][0];
    }
    for (const {item, attr, value} of items) item.setAttribute("aria-checked", String(active[attr] === value));
    const glyph = axes[0].options.find(([value]) => value === active.align)?.[2] || "alignMixed";
    if (trigger.dataset.glyph !== glyph) {
      trigger.innerHTML = icon(glyph);
      trigger.dataset.glyph = glyph;
    }
    if (panel.matches(":popover-open")) placeToolbarPopover(panel, trigger);
  };
}
