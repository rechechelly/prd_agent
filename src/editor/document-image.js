import { toast } from "../shared";
import Image from "@tiptap/extension-image";
import { Fragment, Slice } from "@tiptap/pm/model";
import { isFeishuClipboardImage } from "../../shared/feishu-image.mjs";
import { NodeSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { resizeImageColumn } from "./block-tools";

export const DocumentImage = Image.extend({
  addNodeView() {
    const create = this.parent();
    return (props) => {
      const view = create(props);
      const img = view.dom.querySelector("img");
      const update = view.update.bind(view);
      view.update = (node, ...args) => {
        if (!update(node, ...args)) return false;
        // The native view sets these only on mount and while dragging.
        img.style.width = node.attrs.width ? node.attrs.width + "px" : "";
        img.style.height = node.attrs.height ? node.attrs.height + "px" : "";
        return true;
      };

      const onResize = view.onResize;
      let initial, restoreColumns;
      const fitColumn = (width, tr) => {
        const cell = img.closest("td,th");
        if (!cell || !initial) return;
        if (width === initial.width) {
          restoreColumns?.();
          restoreColumns = null;
          return;
        }
        if (!tr && !restoreColumns) {
          const table = cell.closest("table");
          const columns = [
            ...table.querySelectorAll(":scope > colgroup > col"),
          ];
          const widths = columns.map((col) => col.style.width);
          const tableWidth = table.style.width;
          restoreColumns = () => {
            columns.forEach((col, index) => (col.style.width = widths[index]));
            table.style.width = tableWidth;
          };
        }
        const css = getComputedStyle(cell);
        const padding =
          parseFloat(css.paddingLeft) + parseFloat(css.paddingRight) + 2;
        resizeImageColumn(props.editor, cell, width + padding, tr);
      };
      view.onResize = (width, height) => {
        onResize(width, height);
        fitColumn(width);
      };
      view.dom.addEventListener(
        "pointerdown",
        (event) => {
          if (event.target.closest("[data-resize-handle]"))
            initial = { width: img.offsetWidth, height: img.offsetHeight };
        },
        true,
      );
      view.onCommit = (width, height) => {
        const pos = props.getPos();
        const { state, view: editorView } = props.editor;
        const node = pos == null ? null : state.doc.nodeAt(pos);
        if (node?.type !== props.node.type) return;
        if (initial && width === initial.width && height === initial.height) {
          restoreColumns?.();
          restoreColumns = initial = null;
          img.style.width = node.attrs.width ? node.attrs.width + "px" : "";
          img.style.height = node.attrs.height ? node.attrs.height + "px" : "";
          editorView.focus();
          return;
        }
        const tr = closeHistory(state.tr);
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, width, height });
        fitColumn(width, tr);
        restoreColumns = initial = null;
        tr.setSelection(NodeSelection.create(tr.doc, pos));
        editorView.dispatch(tr);
        editorView.focus();
      };
      return view;
    };
  },
});

function readDocumentImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      reject(new Error("请选择 PNG、JPEG、WebP 或 GIF 图片"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("图片读取失败，请重新选择"));
    reader.readAsDataURL(file);
  });
}

async function atPasteSelection(editor, isCurrent, prepare, insert) {
  let bookmark = editor.state.selection.getBookmark();
  let active = true;
  const track = ({ transaction }) => {
    active &&= isCurrent();
    bookmark = bookmark.map(transaction.mapping);
  };
  editor.on("transaction", track);
  try {
    const result = await prepare();
    if (active && isCurrent()) insert(result, bookmark.resolve(editor.state.doc));
  } catch (error) {
    if (active && isCurrent()) toast(error.message);
  } finally {
    editor.off("transaction", track);
  }
}

export function insertDocumentImage(editor, file, isCurrent) {
  return atPasteSelection(editor, isCurrent, async () => {
    const src = await readDocumentImage(file);
    const image = new window.Image();
    image.src = src;
    await image.decode();
    return { src, image };
  }, ({ src, image }, selection) => {
    const view = editor.view;
    const dom = view.domAtPos(selection.from).node;
    const cell = (dom.nodeType === 1 ? dom : dom.parentElement)?.closest(
      "td,th",
    );
    const width = cell
      ? Math.max(1, Math.min(image.naturalWidth, cell.clientWidth - 20))
      : null;
    const attrs = { src, alt: file.name || "文档图片" };
    if (width)
      Object.assign(attrs, {
        width,
        height: Math.max(
          1,
          Math.round((width * image.naturalHeight) / image.naturalWidth),
        ),
      });
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        closeHistory(tr).setSelection(selection);
        return true;
      })
      .setImage(attrs)
      .run();
  });
}

export async function fetchPastedImage(src) {
  let response;
  try {
    response = await fetch(src, { credentials: isFeishuClipboardImage(src) ? "include" : "same-origin",
      signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw Error();
    return await readDocumentImage(await response.blob());
  } catch {
    if (!isFeishuClipboardImage(src) || location.protocol === "file:") throw Error();
    response = await fetch("./api/document-images/feishu", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ src }),
    });
    if (!response.ok) throw Error();
    return readDocumentImage(await response.blob());
  }
}

async function embeddedImage(src, file) {
  const data = file ? await readDocumentImage(file) : await fetchPastedImage(src);
  const preview = new window.Image();
  preview.src = data;
  await preview.decode();
  return data;
}

// Repair links already present in a saved document, including pastes from older tabs.
export async function embedStoredFeishuImages(editor, isCurrent) {
  const sources = new Set();
  editor.state.doc.descendants(node => {
    if (node.type.name === "image" && isFeishuClipboardImage(node.attrs.src)) sources.add(node.attrs.src);
  });
  if (!sources.size) return;
  const embedded = new Map();
  for (const src of sources) {
    if (!isCurrent()) return;
    try { embedded.set(src, await embeddedImage(src)); }
    catch { /* Keep the original link available for a later attempt. */ }
  }
  if (!isCurrent()) return;
  const tr = editor.state.tr;
  editor.state.doc.descendants((node, pos) => {
    const src = node.type.name === "image" && embedded.get(node.attrs.src);
    if (src) tr.setNodeMarkup(pos, undefined, { ...node.attrs, src });
  });
  if (tr.docChanged) editor.view.dispatch(tr.setMeta("addToHistory", false));
  if (embedded.size < sources.size) toast("部分飞书图片无法转存，请从飞书重新复制这些原图");
}

export function pasteDocumentImages(editor, slice, files, isCurrent) {
  const sources = new Set();
  let images = 0;
  slice.content.descendants(node => {
    if (node.type.name !== "image") return;
    images++;
    const src = node.attrs.src;
    if (/^(https?:|\/\/|blob:|file:|cid:)/i.test(src)) sources.add(src);
  });
  if (!sources.size) return false;
  toast("正在保存粘贴的图片…");
  void atPasteSelection(editor, isCurrent, async () => {
    const resolved = new Map();
    await Promise.all(Array.from(sources, async src => {
      try {
        const data = await embeddedImage(src, images === 1 && files.length === 1 ? files[0] : null);
        resolved.set(src, data);
      } catch {
        resolved.set(src, null);
      }
    }));
    return resolved;
  }, (resolved, selection) => {
    let failures = 0;
    function replace(node) {
      if (node.type.name === "image" && resolved.has(node.attrs.src)) {
        const src = resolved.get(node.attrs.src);
        if (src) return node.type.create({ ...node.attrs, src }, null, node.marks);
        failures++;
        const schema = editor.schema;
        return schema.nodes.paragraph.create(null, schema.text("［" +
          (node.attrs.alt || "图片") + "未保存，请从原文重新复制或插入原图］"));
      }
      return node.isLeaf ? node : node.copy(Fragment.fromArray(node.content.content.map(replace)));
    }
    const content = Fragment.fromArray(slice.content.content.map(replace));
    const tr = closeHistory(editor.state.tr).setSelection(selection)
      .replaceSelection(new Slice(content, slice.openStart, slice.openEnd))
      .setMeta("paste", true).setMeta("uiEvent", "paste");
    editor.view.dispatch(tr.scrollIntoView());
    toast(failures ? failures + " 张图片读取失败，已在正文标出位置" : "粘贴的图片已嵌入正文");
  });
  return true;
}
