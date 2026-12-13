import { ui } from "../../i18n.js";
import { limit } from "./geometry";
import { control } from "./toolbar";

const minimum = 0.5, maximum = 3;

export function installSheetZoom(gridEl, controls, grid) {
  function setZoom(next, anchor) {
    if (!Number.isFinite(next)) return;
    next = limit(next, minimum, maximum);
    if (next === grid.getZoom()) return;
    grid.setZoom(next, anchor);
    reset.textContent = Math.round(next * 100) + "%";
    smaller.disabled = next <= minimum;
    larger.disabled = next >= maximum;
  }
  function step(direction) {
    const tenths = Math.round(grid.getZoom() * 100) / 10;
    const next = direction > 0 ? Math.floor(tenths) + 1 : Math.ceil(tenths) - 1;
    setZoom(next / 10);
  }
  const smaller = control(controls, ui("缩小表格"), () => step(-1), null, "−");
  const reset = control(controls, ui("恢复到 100%"), () => setZoom(1), null, "100%");
  const larger = control(controls, ui("放大表格"), () => step(1), null, "+");
  // Zooming from the footer keeps an in-progress cell edit focused.
  controls.onpointerdown = event => event.preventDefault();
  return installZoomGestures(gridEl, { getZoom: grid.getZoom, setZoom });
}

function installZoomGestures(el, { getZoom, setZoom }) {
  const stop = new AbortController();
  const options = { passive: false, signal: stop.signal };
  let gestureZoom;

  el.addEventListener("wheel", (event) => {
    if (!event.ctrlKey || event.defaultPrevented) return;
    event.preventDefault();
    // WebKit can deliver a wheel event for the same native pinch.
    if (gestureZoom !== undefined || !event.deltaY) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
    const factor = Math.exp(-event.deltaY * unit / 100);
    setZoom(getZoom() * factor, { clientX: event.clientX, clientY: event.clientY });
  }, options);

  el.addEventListener("gesturestart", (event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    gestureZoom = getZoom();
  }, options);
  el.addEventListener("gesturechange", (event) => {
    if (gestureZoom === undefined) return;
    event.preventDefault();
    // GestureEvent.scale is relative to the beginning of the gesture.
    if (Number.isFinite(event.scale) && event.scale > 0)
      setZoom(gestureZoom * event.scale, { clientX: event.clientX, clientY: event.clientY });
  }, options);
  window.addEventListener("gestureend", (event) => {
    if (gestureZoom === undefined) return;
    event.preventDefault();
    gestureZoom = undefined;
  }, { ...options, capture: true });
  window.addEventListener("blur", () => { gestureZoom = undefined; }, { signal: stop.signal });
  return () => stop.abort();
}
