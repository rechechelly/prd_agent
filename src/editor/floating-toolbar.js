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
