import { locale, ui } from "../i18n.js";
import { icon } from "../shared";
import { renderTextPages } from "./markdown";
import { TEXT_ATTACHMENT_EXTENSIONS } from "../../shared/pasted-text.mjs";

export function isTextAttachment(ref) {
  return ref.kind === "paste" || (ref.kind === "upload" &&
    (Number.isInteger(ref.characters) || TEXT_ATTACHMENT_EXTENSIONS.includes(ref.title?.split(".").pop().toLowerCase())));
}

export function pastedReference({ source, ext, opening, closing }, at, refs) {
  let index = 1;
  while (refs.some(ref => ref.title?.startsWith("pasted-" + index + "."))) index++;
  // Keep a local copy until the server acknowledges the upload. Only the
  // resulting upload ID and its display metadata may enter the Agent queue.
  return { kind: "paste", title: "pasted-" + index + "." + ext, text: source,
    characters: source.length, paste: { at, opening, closing } };
}

function button(label, action) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.onclick = action;
  return b;
}

async function preview(ref, restore) {
  const modal = document.createElement("dialog");
  modal.className = "textPreview";
  modal.setAttribute("closedby", "any");
  modal.setAttribute("aria-label", ref.title);
  const heading = document.createElement("h2"), body = document.createElement("div");
  heading.textContent = ref.title;
  body.textContent = ui("加载中…");
  const actions = document.createElement("div");
  actions.className = "actions";
  actions.append(button(ui("关闭"), () => modal.close()));
  modal.append(heading, body, actions);
  document.body.append(modal);
  const controller = new AbortController();
  modal.onclose = () => { controller.abort(); modal.remove(); };
  modal.showModal();
  try {
    let text = ref.text;
    if (text === undefined) {
      const response = await fetch("./api/attachments/" + encodeURIComponent(ref.id) + "/text",
        { signal: controller.signal });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/plain"))
        throw Error(ui("找不到此文本附件，请重新上传"));
      text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer());
    }
    if (!modal.open) return;
    body.replaceChildren();
    renderTextPages(body, text, true);
    if (restore) {
      const restoreButton = button(ui("还原为正文"), () => {
        modal.close();
        restore(text);
      });
      restoreButton.className = "primary";
      actions.append(restoreButton);
    }
  } catch (error) {
    body.textContent = error.message;
  }
}

export function textAttachment(ref, { remove, restore, retry } = {}) {
  const group = document.createElement("span");
  group.className = "ref textRef";
  const open = button("", () => preview(ref, restore));
  open.title = open.ariaLabel = ui("预览附件 ") + ref.title;
  open.innerHTML = icon("doc");
  const title = document.createElement("span");
  title.textContent = ref.title;
  open.append(title);
  if (Number.isInteger(ref.characters)) {
    const count = document.createElement("span");
    count.textContent = ref.characters.toLocaleString(locale) + ui(" 字符");
    open.append(count);
  }
  group.append(open);
  if (retry) group.append(button(ui("重试上传"), retry));
  if (remove) {
    const close = button("×", remove);
    close.ariaLabel = close.title = ui("移除附件 ") + ref.title;
    group.append(close);
  }
  return group;
}
