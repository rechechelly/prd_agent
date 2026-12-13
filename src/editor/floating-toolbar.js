import { ui } from "../i18n.js";
import { updateTableMenuAnchor } from "./toolbar-popover";

export const textMarks = [
  ["bold", ui("加粗"), "B"], ["italic", ui("斜体"), "I"],
  ["strike", ui("删除线"), "S"], ["underline", ui("下划线"), "U"],
];

export function toolbarButton(name, text, click) {
  const b = document.createElement("button");
  b.type = "button";
  b.title = b.ariaLabel = name;
  b.textContent = text;
  b.onmousedown = (e) => e.preventDefault();
  b.onclick = click;
  return b;
}

export function floatingToolbar(label) {
  const bar = document.createElement("div");
  bar.className = "textSelectionBar";
  bar.setAttribute("role", "toolbar");
  bar.ariaLabel = label;
  bar.hidden = true;
  document.body.append(bar);
  return bar;
}

export function placeToolbar(bar, rect, bounds, pinAtTop = false) {
  if (!rect?.height || rect.bottom <= bounds.top || rect.top >= bounds.bottom) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  bar.style.maxWidth = Math.max(1, bounds.width - 6) + "px";
  const x = (Math.max(bounds.left, rect.left) + Math.min(bounds.right, rect.right) - bar.offsetWidth) / 2;
  bar.style.left = Math.max(bounds.left + 3, Math.min(x, bounds.right - bar.offsetWidth - 3)) + "px";
  const above = rect.top - bar.offsetHeight - 6;
  bar.style.top = (above >= bounds.top ? above : pinAtTop ? bounds.top + 4
    : Math.min(rect.bottom + 6, bounds.bottom - bar.offsetHeight - 3)) + "px";
}

export function placeTableToolbar(bar, rect, bounds, overflowPosition) {
  const gap = 5, left = Math.max(0, bounds.left), right = Math.min(innerWidth, bounds.right),
    top = Math.max(0, bounds.top), bottom = Math.min(innerHeight, bounds.bottom);
  if (!rect || rect.right <= left || rect.left >= right || rect.bottom <= top || rect.top >= bottom) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  bar.style.maxHeight = "";
  bar.style.maxWidth = Math.max(0, right - left - 2 * gap) + "px";
  const w = bar.offsetWidth, h = bar.offsetHeight;
  const center = (lo, hi, size, min, max) =>
    Math.max(min + gap, Math.min((Math.max(lo, min) + Math.min(hi, max) - size) / 2, max - size - gap));
  const x = center(rect.left, rect.right, w, left, right), y = center(rect.top, rect.bottom, h, top, bottom);
  const point = [[x, rect.top - gap - h], [x, rect.bottom + gap],
    [rect.right + gap, y], [rect.left - gap - w, y]].find(([px, py]) =>
      px >= left && py >= top && px + w <= right && py + h <= bottom) ??
    overflowPosition?.(rect, {left, right, top, bottom}, gap);
  bar.classList.toggle("tableToolsDocked", !point);
  if (point) {
    bar.style.left = point[0] + "px";
    bar.style.top = point[1] + "px";
  }
  updateTableMenuAnchor(bar, rect, bounds);
}
