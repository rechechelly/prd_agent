import { english, ui } from "../i18n.js";
import { decorate } from "../icons";
import { copyResourceButton } from "../resource-link";
import markup from "./image-viewer.html";
import "./image-viewer.css";

const $ = id => document.getElementById(id);

function downloadName(image, mime) {
  const url = new URL(image.src);
  let name = image.alt;
  if (!name && ["http:", "https:", "file:"].includes(url.protocol)) {
    const basename = url.pathname.split("/").pop();
    try { name = decodeURIComponent(basename); } catch { name = basename; }
  }
  name = (name || ui("图片")).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().slice(0, 180) || ui("图片");
  const extension = mime.split(/[;+]/)[0].split("/")[1];
  return /\.(?:jpe?g|png|gif|webp|avif|svg|bmp|ico|tiff?)$/i.test(name) || !extension
    ? name : name + "." + (extension === "jpeg" ? "jpg" : extension);
}

export function installImageViewer() {
  document.body.insertAdjacentHTML("beforeend", english ? markup.replace(/(title|aria-label)="([^"]+)"/g, (_, attr, text) => attr + '="' + ui(text) + '"') : markup);
  const dialog = $("imageViewer");
  decorate(dialog);
  const viewport = dialog.querySelector(".imageViewport");
  const stage = dialog.querySelector(".imageStage");
  const preview = stage.querySelector("img");
  const smaller = $("imageZoomOut"), larger = $("imageZoomIn"), size = $("imageSize");
  const rotate = $("imageRotate"), download = $("imageDownload"), status = $("imageDownloadStatus");
  const copy = copyResourceButton(ui("复制图片链接"), () => preview.src);
  download.before(copy);
  let zoom = null, turns = 0, scale = 1, minimum = 0.1, pending;
  let drag;

  function updatePan() {
    const overflow = viewport.scrollWidth > viewport.clientWidth || viewport.scrollHeight > viewport.clientHeight;
    viewport.classList.toggle("canPan", overflow);
    if (!overflow) endDrag();
  }

  function endDrag() {
    if (!drag) return;
    const { id } = drag;
    drag = undefined;
    viewport.classList.remove("panning");
    if (viewport.hasPointerCapture(id)) viewport.releasePointerCapture(id);
  }

  stage.onpointerdown = event => {
    if (event.pointerType !== "mouse" || event.button !== 0 || !viewport.classList.contains("canPan")) return;
    event.preventDefault();
    drag = { id:event.pointerId, x:event.clientX, y:event.clientY, left:viewport.scrollLeft, top:viewport.scrollTop };
    viewport.setPointerCapture(drag.id);
    viewport.classList.add("panning");
  };
  viewport.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    if (!(event.buttons & 1)) return endDrag();
    viewport.scrollLeft = drag.left + drag.x - event.clientX;
    viewport.scrollTop = drag.top + drag.y - event.clientY;
  };
  viewport.onpointerup = viewport.onpointercancel = viewport.onlostpointercapture = event => {
    if (drag?.id === event.pointerId) endDrag();
  };
  window.addEventListener("blur", endDrag);

  function render(centerX = 0.5, centerY = 0.5) {
    if (!dialog.open) return;
    const width = preview.naturalWidth, height = preview.naturalHeight;
    const ready = preview.complete && width > 0 && height > 0;
    const sideways = turns % 2 !== 0;
    const w = sideways ? height : width, h = sideways ? width : height;
    const fit = ready ? Math.min(1, viewport.offsetWidth / w, viewport.offsetHeight / h) : 1;
    minimum = Math.min(0.1, fit / 2);
    scale = zoom ?? fit;
    stage.style.width = w * scale + "px";
    stage.style.height = h * scale + "px";
    preview.style.width = width * scale + "px";
    preview.style.height = height * scale + "px";
    preview.style.transform = "translate(-50%, -50%) rotate(" + (-turns * 90) + "deg)";
    viewport.scrollLeft = centerX * w * scale - viewport.clientWidth / 2;
    viewport.scrollTop = centerY * h * scale - viewport.clientHeight / 2;
    updatePan();
    $("imageScale").value = ready ? Number((scale * 100).toFixed(scale < 0.01 ? 1 : 0)) + "%" : "—";
    smaller.disabled = !ready || scale <= minimum;
    larger.disabled = !ready || scale >= 8;
    rotate.disabled = size.disabled = !ready;
    const original = zoom === 1;
    size.textContent = original ? ui("适应") : "1:1";
    size.title = size.ariaLabel = original ? ui("适应窗口") : ui("原始尺寸");
  }

  // Anchor the viewport on the same part of the image when its bounds change.
  function adjust(nextZoom, rotating = false) {
    const x = stage.offsetWidth > viewport.clientWidth ? (viewport.scrollLeft + viewport.clientWidth / 2) / stage.offsetWidth : 0.5;
    const y = stage.offsetHeight > viewport.clientHeight ? (viewport.scrollTop + viewport.clientHeight / 2) / stage.offsetHeight : 0.5;
    zoom = nextZoom;
    if (rotating) turns = (turns + 1) % 4;
    render(rotating ? y : x, rotating ? 1 - x : y);
  }

  smaller.onclick = () => adjust(Math.max(minimum, scale / 1.25));
  larger.onclick = () => adjust(Math.min(8, scale * 1.25));
  size.onclick = () => adjust(zoom === 1 ? null : 1);
  rotate.onclick = () => adjust(zoom, true);
  preview.onload = preview.onerror = () => render();
  new ResizeObserver(() => { if (zoom === null) render(); else updatePan(); }).observe(viewport, { box: "border-box" });

  download.onclick = async () => {
    const request = pending = new AbortController();
    download.disabled = true;
    status.hidden = true;
    try {
      const response = await fetch(preview.src, { signal: request.signal });
      if (!response.ok) throw Error();
      const blob = await response.blob();
      request.signal.throwIfAborted();
      if (!blob.type.startsWith("image/")) throw Error();
      const link = document.createElement("a");
      link.download = downloadName(preview, blob.type);
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      if (!request.signal.aborted) {
        status.textContent = ui("下载失败，可在图片上点右键另存原图。");
        status.hidden = false;
      }
    } finally {
      if (pending === request) {
        pending = undefined;
        download.disabled = false;
      }
    }
  };
  $("closeImage").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    endDrag();
    pending?.abort();
    preview.removeAttribute("src");
  });

  function open(image) {
    pending?.abort();
    status.hidden = true;
    zoom = null;
    turns = 0;
    preview.alt = image.alt || "";
    preview.src = image.currentSrc || image.src;
    copy.hidden = !/^https?:$/.test(location.protocol) ||
      !/^(data:image\/(?:png|jpeg|webp|gif);base64,|https?:.*\/api\/resources\/[0-9a-f]{64}$)/i.test(preview.src);
    dialog.showModal();
    download.disabled = false;
    render();
  }
  return open;
}
