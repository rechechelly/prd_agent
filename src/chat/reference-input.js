import { ui } from "../i18n.js";
import { contextTransfer } from "../../shared/assistant-context.mjs";
import { TEXT_ATTACHMENT_EXTENSIONS } from "../../shared/pasted-text.mjs";
import { online } from "../service";
import { $, toast } from "../shared";

const selectionType = "application/x-xuye-selection";

export function installReferenceInput({ editor, getFile, sourceSelection, quoteSelection, attachFile, uploadFiles, attachText }) {
  const panel = $("agent"), htmlInput = $("htmlInput"), composer = $("question");
  let dragged, draggingComposerText = false;

  function remember(event, selection, raw) {
    const file = getFile();
    dragged = { file, source: file.html, selection, raw, doc: editor.state.doc };
    event.dataTransfer.setData(selectionType, file.id);
  }
  editor.view.dom.addEventListener("dragstart", event => {
    const { selection } = editor.state;
    if (!selection.empty && (selection.node?.type.name === "image" || editor.state.doc.textBetween(selection.from, selection.to)))
      remember(event, selection);
  });
  htmlInput.addEventListener("dragstart", event => {
    const range = sourceSelection();
    if (range) remember(event, null, range);
  });
  const accepts = transfer => [contextTransfer, selectionType, "text/plain", "Files"]
    .some(type => transfer.types.includes(type));
  composer.addEventListener("dragstart", () => { draggingComposerText = true; });
  panel.ondragover = event => {
    if (draggingComposerText || !accepts(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    panel.classList.add("accept-context");
  };
  panel.ondragleave = event => {
    if (!panel.contains(event.relatedTarget)) panel.classList.remove("accept-context");
  };
  document.addEventListener("dragend", () => {
    dragged = null;
    draggingComposerText = false;
    panel.classList.remove("accept-context");
  });
  // Handle references before the rich-text editor inserts the drop as content.
  panel.addEventListener("drop", event => {
    const transfer = event.dataTransfer;
    panel.classList.remove("accept-context");
    if (draggingComposerText || !accepts(transfer)) return;
    event.preventDefault();
    event.stopPropagation();
    if (transfer.types.includes(contextTransfer)) {
      try { attachFile(JSON.parse(transfer.getData(contextTransfer))); }
      catch { toast(ui("无法读取这份文件引用")); }
    } else if (transfer.types.includes(selectionType)) {
      const captured = dragged;
      dragged = null;
      if (!captured || captured.file !== getFile() || captured.source !== captured.file.html ||
          (!captured.raw && captured.doc !== editor.state.doc))
        return toast(ui("选区来源已变化，请在当前文件重新划词"));
      quoteSelection(captured.selection, captured.raw);
    } else if (transfer.files.length) {
      uploadFiles(Array.from(transfer.files));
    } else {
      const text = transfer.getData("text/plain");
      if (text.trim()) attachText(text);
    }
  }, true);
  composer.addEventListener("paste", event => {
    const data = event.clipboardData;
    if (!data) return;
    let images = Array.from(data.files).filter(file => file.type.startsWith("image/"));
    if (!images.length) images = Array.from(data.items)
      .filter(item => item.kind === "file" && item.type.startsWith("image/"))
      .map(item => item.getAsFile()).filter(Boolean);
    if (!images.length) return;
    if (!data.getData("text/plain") && !data.getData("text/markdown")) {
      event.preventDefault();
      event.stopPropagation();
    }
    uploadFiles(images);
  }, true);
  $("chatFiles").accept += TEXT_ATTACHMENT_EXTENSIONS.map(ext => ",." + ext).join("");
  $("attachContext").onclick = () => {
    if (online) $("chatFiles").click();
    else toast(ui("请在登录版写作助手中上传附件"));
  };
  $("chatFiles").onchange = event => {
    const files = Array.from(event.target.files);
    event.target.value = "";
    uploadFiles(files);
  };
}
