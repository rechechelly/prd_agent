import { ui } from "./i18n.js";
export const $ = (id) => document.getElementById(id);
export const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export { icon, decorate } from "./icons";
let timer;
export function toast(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => ($("toast").hidden = true), 2800);
}
export function dialog(title, fields, callback, action = ui("确定")) {
  $("modalForm").oninput = null;
  $("cancel").textContent = ui("取消");
  $("modalTitle").textContent = title;
  $("fields").innerHTML = fields;
  $("submit").hidden = false;
  $("submit").disabled = false;
  $("submit").textContent = action;
  $("submit").classList.toggle("danger", action === ui("删除"));
  $("modal").showModal();
  $("modalForm").onsubmit = (e) => {
    e.preventDefault();
    if (!e.target.reportValidity()) return;
    const data = Object.fromEntries(new FormData(e.target));
    if (callback(data) !== false) $("modal").close();
  };
}
$("cancel").onclick = () => $("modal").close();
export function confirmDelete(message, onConfirm) {
  dialog(ui("确认删除"), "<p>" + esc(message) + "</p>", onConfirm, ui("删除"));
}

// Browsers with native light dismiss handle the topmost dialog and its backdrop.
if (!("closedBy" in HTMLDialogElement.prototype)) {
  let pressed;
  function backdrop(event) {
    const dialog = event.target;
    if (
      !(dialog instanceof HTMLDialogElement) ||
      !dialog.matches('[open][closedby="any"]')
    )
      return null;
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left ||
      event.clientX >= rect.right ||
      event.clientY < rect.top ||
      event.clientY >= rect.bottom
      ? dialog
      : null;
  }
  document.addEventListener(
    "pointerdown",
    (event) => {
      pressed = event.button === 0 && event.isPrimary ? backdrop(event) : null;
    },
    true,
  );
  document.addEventListener(
    "pointercancel",
    () => {
      pressed = null;
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      const dialog = backdrop(event);
      if (event.detail && dialog && pressed === dialog) dialog.close();
      pressed = null;
    },
    true,
  );
}
