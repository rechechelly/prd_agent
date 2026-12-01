import { $ } from "../shared";

export function installImageViewer() {
  const dialog = $("imageViewer");
  const preview = dialog.querySelector("img");
  const size = $("imageSize");
  size.onclick = () => {
    const original = dialog.classList.toggle("originalSize");
    size.textContent = original ? "适应窗口" : "原始尺寸";
  };
  $("closeImage").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    preview.removeAttribute("src");
    dialog.classList.remove("originalSize");
    size.textContent = "原始尺寸";
  });

  function open(image) {
    preview.src = image.currentSrc || image.src;
    preview.alt = image.alt || "文档图片";
    dialog.showModal();
  }
  $("paper").addEventListener("click", event => {
    if (!(event.target instanceof HTMLImageElement) || !event.target.closest(".tiptap") ||
        event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    open(event.target);
  });
  return open;
}
