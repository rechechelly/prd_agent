import { ui } from "../i18n.js";
export function createFillPreview() {
  const label = document.createElement("div");
  label.className = "tableFillValue";
  label.setAttribute("role", "status");
  label.hidden = true;
  document.body.append(label);
  return {
    show(value, cell, bounds) {
      label.textContent = String(value ?? "") || ui("空白");
      label.hidden = false;
      const gap = 8, width = label.offsetWidth, height = label.offsetHeight;
      const left = Math.max(gap, bounds.left), right = Math.min(innerWidth - gap, bounds.right);
      const top = Math.max(gap, bounds.top), bottom = Math.min(innerHeight - gap, bounds.bottom);
      let x = cell.right + gap, y = cell.bottom - height;
      if (x + width > right) x = cell.left - width - gap;
      if (x < left) {
        x = Math.max(left, Math.min(cell.right - width, right - width));
        y = cell.bottom + gap + height <= bottom ? cell.bottom + gap : cell.top - height - gap;
      }
      label.style.left = x + "px";
      label.style.top = Math.max(top, Math.min(y, bottom - height)) + "px";
    },
    hide: () => { label.hidden = true; },
    remove: () => label.remove(),
  };
}
