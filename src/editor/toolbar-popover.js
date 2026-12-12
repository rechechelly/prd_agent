const tableAnchors = new WeakMap();

export function updateTableMenuAnchor(bar, selection, bounds) {
  tableAnchors.set(bar, { selection, bounds });
  const trigger = bar.querySelector('[aria-expanded="true"]');
  const panel = trigger?.popoverTargetElement;
  if (panel?.matches(":popover-open")) placeToolbarPopover(panel, trigger);
}

export function placeToolbarPopover(panel, trigger) {
  const box = trigger.getBoundingClientRect();
  let top = box.bottom + 3;
  const filter = trigger.closest(".ss-filter-panel")?.getBoundingClientRect();
  const anchor = tableAnchors.get(trigger.closest(".cellToolbar"));
  const sheet = trigger.closest(".sheet-editor");
  const bounds = filter || anchor?.bounds || sheet?.getBoundingClientRect();
  const minX = Math.max(0, bounds?.left ?? 0) + 4;
  const right = Math.min(innerWidth, bounds?.right ?? innerWidth) - 4;
  const bottom = Math.min(innerHeight, filter?.bottom ?? innerHeight);
  panel.style.maxHeight = Math.max(1, Math.min(innerHeight * 0.40, bottom - top - 6)) + "px";
  panel.style.maxWidth = Math.max(1, right - minX) + "px";
  if (trigger.matches('[role="combobox"]')) panel.style.minWidth = Math.min(box.width, right - minX) + "px";
  const width = panel.offsetWidth, maxX = right - width;
  let left = Math.max(minX, Math.min(maxX, box.left));
  if (anchor && !sheet) {
    // Keep document submenus next to their button. Open upwards when the selection is immediately below it.
    const selection = anchor.selection;
    const overlaps = left < selection.right && left + width > selection.left;
    const upperEdge = overlaps && selection.bottom <= box.top ? Math.max(4, selection.bottom + 3) : 4;
    const lowerEdge = overlaps && selection.top >= box.bottom ? Math.min(bottom - 4, selection.top - 3) : bottom - 4;
    const above = box.top - 3 - upperEdge, below = lowerEdge - top;
    const height = Math.min(innerHeight * 0.4, panel.scrollHeight + panel.offsetHeight - panel.clientHeight);
    const upwards = below < height && above > below;
    panel.style.maxHeight = Math.max(1, Math.min(height, upwards ? above : below)) + "px";
    panel.style.left = left + "px";
    panel.style.top = (upwards ? box.top - 3 - panel.offsetHeight : top) + "px";
    return;
  }
  const selections = anchor ? [anchor.selection] : [];
  if (sheet && trigger.closest(".ss-toolbar")) {
    const grid = sheet.querySelector(".ss-grid");
    const viewport = grid.getBoundingClientRect();
    for (const el of grid.querySelectorAll(".ss-outline:not(.ss-fill-preview)")) {
      const rect = el.getBoundingClientRect();
      if (rect.bottom > viewport.top && rect.top < viewport.bottom && rect.right > viewport.left && rect.left < viewport.right)
        selections.push(rect);
    }
  }
  const across = selections.filter(r => r.bottom > top && r.top < top + panel.offsetHeight);
  const under = across.filter(r => r.left < left + width && r.right > left);
  if (under.length) {
    const room = Math.min(...under.map(r => r.top)) - top - 4;
    if (room >= 80) panel.style.maxHeight = room + "px";
    else {
      const sides = across.flatMap(r => [r.left - width - 4, r.right + 4])
        .filter(x => x >= minX && x <= maxX && across.every(r => x + width <= r.left || x >= r.right));
      if (sides.length) left = sides.sort((a, b) => Math.abs(a - left) - Math.abs(b - left))[0];
      else if (sheet && anchor) {
        const below = Math.max(top, Math.min(anchor.bounds.bottom, anchor.selection.bottom) + 4);
        if (room >= 30) panel.style.maxHeight = Math.min(panel.offsetHeight, room) + "px";
        else if (bottom - below >= 36) {
          top = below;
          panel.style.maxHeight = Math.min(panel.offsetHeight, bottom - top - 4) + "px";
        } else {
          const edge = Math.min(box.top, Math.max(anchor.bounds.top, anchor.selection.top)) - 3;
          panel.style.maxHeight = Math.max(1, Math.min(panel.offsetHeight, edge - 4)) + "px";
          top = edge - panel.offsetHeight;
        }
      }
    }
  }
  panel.style.left = left + "px";
  panel.style.top = top + "px";
}

export function installToolbarPopover(panel, trigger, initialFocus) {
  panel.popover = "auto";
  trigger.popoverTargetElement = panel;
  trigger.setAttribute("aria-expanded", "false");
  let events;
  function position() { placeToolbarPopover(panel, trigger); }
  panel.addEventListener("beforetoggle", e => {
    trigger.setAttribute("aria-expanded", String(e.newState === "open"));
    events?.abort();
    if (e.newState === "closed") return;
    events = new AbortController();
    window.addEventListener("resize", position, {signal:events.signal});
    document.addEventListener("scroll", e => {
      if (!panel.contains(e.target)) position();
    }, {capture:true, signal:events.signal});
  });
  trigger.onclick = event => {
    event.preventDefault();
    if (panel.matches(":popover-open")) return panel.hidePopover();
    panel.showPopover({ source:trigger });
    position();
    const item = initialFocus();
    if (item) {
      item.focus({preventScroll:true});
      item.scrollIntoView({block:"nearest", container:"nearest"});
    }
  };
}
