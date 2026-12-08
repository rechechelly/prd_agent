// The grid virtualizes its header cells, so measure the current anchor after every grid render.
export function placeGridMenu(panel, anchor, grid, scrollByScreenY) {
  if (!anchor || panel.hidden) return;
  const root = grid.parentElement, bounds = root.getBoundingClientRect();
  const box = anchor.getBoundingClientRect(), top = box.bottom + 3, gap = 4;
  const width = panel.offsetWidth;
  const left = Math.max(bounds.left + gap, Math.min(box.left, bounds.right - width - gap));
  const selections = [...grid.querySelectorAll(".ss-outline:not(.ss-fill-preview), .ss-formula-ref")]
    .map(el => el.getBoundingClientRect()).filter(r => r.bottom > top && r.top < top + panel.offsetHeight);
  const candidates = [left, ...selections.flatMap(r => [r.right + gap, r.left - width - gap])];
  const x = candidates.find(x => x >= bounds.left && x + width <= bounds.right &&
    selections.every(r => x >= r.right || x + width <= r.left));
  // A full-width selection leaves no overlay space. Keep the panel below the grid in layout.
  const dock = x == null || bounds.bottom - top < Math.min(90, panel.scrollHeight);
  panel.classList.toggle("ss-menu-docked", dock);
  panel.style.left = (x ?? left) - bounds.left + "px";
  panel.style.top = top - bounds.top + "px";
  panel.style.maxHeight = Math.max(24, Math.min(bounds.height * 0.4, dock ? Infinity : bounds.bottom - top - gap)) + "px";
  const overflow = box.bottom - grid.getBoundingClientRect().bottom;
  if (dock && overflow > 0 && grid.contains(anchor))
    scrollByScreenY(overflow);
}
