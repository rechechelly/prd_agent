import { documentBlocks } from "./document-blocks.mjs";
import { documentContent } from "../workspace/document-format.mjs";
import { cellSelectionScope } from "./cell-selection.mjs";
import { createHash } from "node:crypto";
import { fault } from "../storage.mjs";
import { maskImages } from "../workspace/online-images.mjs";
import { editOnlineFileBody } from "../../shared/online-file-edit.mjs";

// Bind a selection to the exact document revision the user saw.
export function selectionScope(refs, ownerId, doc, appendedLength = 0) {
  const ranges = (refs || []).filter(ref => ref?.kind === "range");
  if (!ranges.length) return;
  const [{ id, start, end, digest }] = ranges;
  const source = doc.html || "";
  if (ranges[0].cells) {
    if (ranges.length !== 1 || id !== ownerId || doc.type !== "文档" || typeof ranges[0].text !== "string" ||
        digest !== createHash("sha256").update(source).digest("hex"))
      fault("表格或正文已变化，请重新选择单元格后发送。", 409);
    return cellSelectionScope(ranges[0], maskImages(source));
  }
  if (ranges.length !== 1 || typeof ranges[0].text !== "string" || id !== ownerId || !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) || start < 0 || end <= start || end > source.length ||
      digest !== createHash("sha256").update(source).digest("hex"))
    fault("选区来源或正文已变化，请重新划词后发送。", 409);
  const rich = doc.type === "文档";
  const blocks = rich ? documentBlocks(source, start, end) : {};
  const wholeBlocks = blocks.begin !== undefined;
  const from = wholeBlocks ? blocks.begin : start;
  const to = wholeBlocks ? blocks.finish : end;
  const prefix = maskImages(source.slice(0, from));
  const fragment = maskImages(source.slice(from, to));
  const near = maskImages(source.slice(to, blocks.finish ?? to));
  const far = maskImages(source.slice(blocks.finish ?? to));
  if (prefix + fragment + near + far !== maskImages(source))
    fault("选区跨越内嵌图片数据，请选择文字或完整的图片标签。");
  function rangeEnd(html) {
    return html.length - far.length - appendedLength - near.length;
  }
  function read(html) {
    const end = rangeEnd(html);
    if (end < prefix.length || !html.startsWith(prefix) || !html.startsWith(near, end) || !html.endsWith(far))
      throw Error("选区外的内容已有变更，请重新选择。");
    return html.slice(prefix.length, end);
  }
  return {
    fileId: id, fragment, read, wholeBlocks, canAppend: blocks.finish !== undefined,
    appendedLength: () => appendedLength,
    async append(html, content, format, save) {
      read(html);
      if (blocks.finish === undefined) throw Error("请先选择文档中的段落或列表。");
      const blocksHtml = documentContent(content, format || "markdown", rich);
      if (!blocksHtml.trim()) throw Error("请提供需要追加的正文。");
      const at = html.length - far.length;
      const size = maskImages(blocksHtml).length;
      appendedLength += size;
      try { return await save(html.slice(0, at) + blocksHtml + html.slice(at)); }
      catch (error) { appendedLength -= size; throw error; }
    },
    imageIds: Array.isArray(ranges[0].imageIds) ? ranges[0].imageIds : [...fragment.matchAll(/<img\b[^>]*?\bsrc=["'](xuye-image:[a-f0-9]{64})["']/gi)].map(m => m[1]),
    replace(html, replacement, format) {
      const before = read(html);
      if (format !== undefined) {
        if (!wholeBlocks) throw Error("只有完整选中的段落或列表可整体改为 Markdown。新开列表请传 append:true，将新块放到选区所在段落或列表之后。");
        replacement = documentContent(replacement, format, rich);
      } else if (doc.type !== "交互 HTML") {
        // Preserve inline marks and block boundaries at both ends of a rich-text selection.
        const markup = /<!--[^]*?-->|<\/?[a-z][^>]*>/gi;
        const tags = before.match(markup) || [];
        const after = replacement.match(markup) || [];
        if (tags.length && !after.length && !wholeBlocks) throw Error("替换须保留选区原有标签。新开独立列表可传 append:true、format:markdown。");
        if (wholeBlocks && !after.length) {
          const tokens = before.split(/(<[^>]+>)/g);
          const text = tokens.map((v,i) => i % 2 === 0 && v.trim() ? i : -1).filter(i => i >= 0);
          if (text.length !== 1) throw Error("请保留原有 HTML 结构，或传 format:markdown 重写整组选中块。");
          tokens[text[0]] = replacement;
          replacement = tokens.join("");
        } else if (JSON.stringify(tags) !== JSON.stringify(after))
          throw Error("请保留选区片段中的全部 HTML 标签和顺序，仅修改文字。");
      }
      return editOnlineFileBody(ownerId, html, [{
        range: { fileId: id, from: prefix.length, to: rangeEnd(html) }, content: replacement,
      }]);
    },
  };
}
