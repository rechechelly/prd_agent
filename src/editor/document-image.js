import { ui } from "../i18n.js";
import { toast } from "../shared";
import { online } from "../service";
import { imageAddress, resourceURL } from "../resource-link";
import Image from "@tiptap/extension-image";
import { Fragment, Slice } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { resizeImageColumn } from "./block-tools";
import { isPrdShotName } from "../../shared/workspace-files.mjs";

// Tiptap's default parser coerces numeric attributes, but "007" and "7" are distinct views.
function shotName(image) {
  const name = image.getAttribute("data-prd-shot");
  return isPrdShotName(name) ? name : null;
}

export const DocumentImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent(),
      "data-prd-shot": { default: null, parseHTML: shotName },
    };
  },
  parseHTML() {
    // A PRD may be saved before the first screenshot supplies its src.
    return [...this.parent(), {
      tag: "img[data-prd-shot]:not([src])",
      getAttrs: image => shotName(image) ? {} : false,
    }];
  },
  addNodeView() {
    const create = this.parent();
    return (props) => {
      const attrs = props.node.attrs;
      if (!attrs.src && attrs["data-prd-shot"]) {
        const dom = document.createElement("div");
        dom.textContent = ui("截图 ") + (attrs.alt || attrs["data-prd-shot"]);
        dom.style.cssText = props.HTMLAttributes.style || "";
        return { dom };
      }
      const view = create(props);
      const img = view.dom.querySelector("img");
      // Move the entire resize box, including its handles, with the image.
      function alignBox() {
        view.dom.style.marginInlineStart = img.style.marginInlineStart;
        img.style.marginInlineStart = img.style.maxWidth = "";
      }
      alignBox();
      const update = view.update.bind(view);
      view.update = (node, ...args) => {
        if (!update(node, ...args)) return false;
        alignBox();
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

async function readDocumentImage(file) {
  if (!file || !/^image\/(png|jpeg|webp|gif)$/.test(file.type))
    throw new Error(ui("请选择 PNG、JPEG、WebP 或 GIF 图片"));
  if (online) return imageAddress(file);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(ui("图片读取失败，请重新选择")));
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
    const attrs = { src, alt: file.name || ui("文档图片") };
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
  const response = await fetch(src, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw Error(ui("图片读取失败"));
  return readDocumentImage(await response.blob());
}

async function embeddedImage(src, file) {
  const data = file ? await readDocumentImage(file) : await fetchPastedImage(src);
  const preview = new window.Image();
  preview.src = data;
  await preview.decode();
  return data;
}

export function pasteDocumentImages(editor, slice, files, isCurrent) {
  const sources = new Set();
  let images = 0;
  slice.content.descendants(node => {
    if (node.type.name !== "image") return;
    images++;
    const src = node.attrs.src;
    if (online && src?.startsWith(resourceURL(""))) return;
    if (/^(https?:|\/\/|blob:|file:|cid:)/i.test(src) ||
        (online && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(src))) sources.add(src);
  });
  if (!sources.size) return false;
  toast(ui("正在保存粘贴的图片…"));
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
          (node.attrs.alt || ui("图片")) + ui("未保存，请从原文重新复制或插入原图］")));
      }
      return node.isLeaf ? node : node.copy(Fragment.fromArray(node.content.content.map(replace)));
    }
    const content = Fragment.fromArray(slice.content.content.map(replace));
    const tr = closeHistory(editor.state.tr).setSelection(selection)
      .replaceSelection(new Slice(content, slice.openStart, slice.openEnd))
      .setMeta("paste", true).setMeta("uiEvent", "paste");
    editor.view.dispatch(tr.scrollIntoView());
    toast(failures ? failures + ui(" 张图片读取失败，已在正文标出位置") : ui("粘贴的图片已嵌入正文"));
  });
  return true;
}
