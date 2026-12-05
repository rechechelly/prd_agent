// Menus grow down from the input. A table toolbar can reserve a strip outside the grid
// so that even a whole-column selection stays visible while a menu is open.
export function placeToolbarPopover(panel, trigger) {
  const host = trigger.closest(".ss-toolbar, .cellToolbar");
  if (host?.matches(".cellToolbar")) host.classList.add("pickerDock");
  const box = trigger.getBoundingClientRect();
  const top = box.bottom + 3;
  const filter = trigger.closest(".ss-filter-panel");
  const bottom = filter ? Math.min(innerHeight, filter.getBoundingClientRect().bottom) : innerHeight;
  panel.style.maxHeight = Math.max(1, Math.min(innerHeight * 0.40, bottom - top - 6)) + "px";
  if (trigger.matches('[role="combobox"]')) panel.style.minWidth = Math.min(box.width, innerWidth - 12) + "px";
  panel.style.left = Math.max(6, Math.min(innerWidth - panel.offsetWidth - 6, box.left)) + "px";
  if (filter) {
    const bounds = filter.getBoundingClientRect();
    panel.style.maxWidth = bounds.width - 8 + "px";
    panel.style.left = Math.max(bounds.left + 4, Math.min(box.left, bounds.right - panel.offsetWidth - 4)) + "px";
  }
  panel.style.top = top + "px";
  if (host) {
    const room = Math.max(0, top + panel.offsetHeight + 4 - host.getBoundingClientRect().bottom);
    host.style.setProperty("--picker-space", room + "px");
  }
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
    if (e.newState === "closed") {
      const host = trigger.closest(".ss-toolbar, .cellToolbar");
      host?.classList.remove("pickerDock");
      host?.style.removeProperty("--picker-space");
      return;
    }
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
    initialFocus()?.focus({ preventScroll:true });
    panel.querySelector(":focus")?.scrollIntoView({block:"nearest"});
  };
}
