import { ui } from "../i18n.js";
export function reviewButtons(decide, conflict = false) {
  const bar = document.createElement("span");
  bar.className = "inline-edit-actions";
  if (conflict) bar.append(ui("修改冲突 "));
  for (const [label, keep] of [["Undo", false], ["Keep", true]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = conflict ? (keep ? ui("采用建议") : ui("保留当前")) : label;
    button.title = (keep ? ui("采用") : ui("放弃")) + ui("此处修改");
    button.onclick = e => { e.stopPropagation(); e.preventDefault(); decide(keep); };
    bar.append(button);
  }
  return bar;
}

export function placeReviewButtons(bar, target, bounds) {
  bar.hidden = !target || target.bottom <= bounds.top || target.top >= bounds.bottom ||
    target.right <= bounds.left || target.left >= bounds.right;
  if (bar.hidden) return;
  const x = Math.min(target.right, bounds.right) - bar.offsetWidth;
  const below = Math.min(bounds.bottom, target.bottom) + 2;
  bar.style.left = Math.max(bounds.left, x) + "px";
  bar.style.top = (below + bar.offsetHeight <= bounds.bottom ? below :
    Math.max(bounds.top, target.top - bar.offsetHeight - 2)) + "px";
}
