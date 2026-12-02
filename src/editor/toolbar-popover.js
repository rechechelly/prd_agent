export function placeToolbarPopover(panel, trigger, bar) {
  const anchor = trigger.getBoundingClientRect(), toolbar = bar.getBoundingClientRect();
  const x = (anchor.left + anchor.right - panel.offsetWidth) / 2;
  const below = innerHeight - toolbar.bottom;
  const y = below >= panel.offsetHeight + 10 || below >= toolbar.top
    ? toolbar.bottom + 4 : toolbar.top - panel.offsetHeight - 4;
  panel.style.left = Math.max(6, Math.min(innerWidth - panel.offsetWidth - 6, x)) + "px";
  panel.style.top = Math.max(6, Math.min(innerHeight - panel.offsetHeight - 6, y)) + "px";
}

export function installToolbarPopover(panel, trigger, bar, initialFocus) {
  panel.popover = "auto";
  trigger.popoverTargetElement = panel;
  trigger.setAttribute("aria-expanded", "false");
  trigger.onclick = event => {
    event.preventDefault();
    if (panel.matches(":popover-open")) return panel.hidePopover();
    panel.showPopover({ source:trigger });
    placeToolbarPopover(panel, trigger, bar);
    initialFocus().focus({ preventScroll:true });
  };
  panel.ontoggle = () => trigger.setAttribute("aria-expanded", String(panel.matches(":popover-open")));
}
