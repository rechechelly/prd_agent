import { onlineReader } from "../workspace/tool-types.mjs";
import { fileKey, maxAttachmentBytes, resolveFile } from "../../shared/assistant-context.mjs";
import { attachment, attachmentBytes, imageAttachment, referenceImage } from "../attachments/attachments.mjs";
import { attachmentForModel } from "../attachments/model-images.mjs";
import { imageDataUrl } from "../attachments/image-source.mjs";
import { fault } from "../storage.mjs";
export async function prepareReferences(docs, refs, files, scope, model, images, sheetReferences = []) {
  if (!Array.isArray(refs)) fault("引用格式有误");
  const list = [...sheetReferences],
    pictures = [],
    seen = new Set();
  // Keep the initial message small. All selected sources remain readable in full.
  let remaining = Math.max(0, 16000 - JSON.stringify(sheetReferences).length),
    pictureBytes = 0;
  for (const ref of refs) {
    if (!ref || typeof ref !== "object") fault("引用格式有误");
    if (ref.kind === "sheet_range") continue;
    let title, content, file, originalFile;
    if (ref.kind === "range") {
      if (ref.historyOnly || !scope) continue;
      const fragment = scope.fragment.slice(0, 4000);
      const truncated = fragment.length < scope.fragment.length;
      list.push({ title: ref.title, id: ref.id, start: ref.start, end: ref.end, unit: ref.cells ? "Table selection. In fragment, cell is the address and header is its column name. Use this table for each operation and content_version as base_version." : "UTF-16 source offsets, start inclusive, end exclusive",
        ...(scope.cells && {table:scope.table, content_version:scope.contentVersion}),
        ...(scope.canAppend && { append_blocks: "For new paragraphs or lists use append:true, format:markdown and content" }),
        ...(scope.imageIds?.length && {image_ids: scope.imageIds}),
        ...(scope.wholeBlocks && { whole_blocks:true }),
        text: ref.text.slice(0, 2000), fragment, truncated,
        ...(truncated && { [onlineReader(docs.find(doc => doc.id === scope.fileId)?.type)]: { id: scope.fileId, selection: true, offset: fragment.length } }) });
      continue;
    }
    if (ref.kind === "image") {
      const key = "upload-" + ref.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const image = referenceImage(ref.id, ref.historyOnly);
      images.registerAttachment(image.source_id, () => imageDataUrl(image.bytes ? image : imageAttachment(ref.id)));
      file = key + "." + image.mime.split("/")[1];
      list.push({
        title: image.title,
        image_id: image.source_id,
        file,
        ...(ref.historyOnly ? { historyOnly: true } : { message_image: pictures.length + 1 }),
      });
      if (ref.historyOnly) {
        files[file] = () => imageAttachment(ref.id).bytes;
        continue;
      }
      pictureBytes += image.bytes.length;
      if (pictureBytes > maxAttachmentBytes)
        fault("本次提问的图片合计超过 50 MB，请分次发送。", 413);
      files[file] = image.bytes;
      pictures.push(await attachmentForModel(image, model));
      continue;
    }
    if (ref.kind === "upload") {
      const key = "upload-" + ref.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const item = attachment(ref.id);
      ({ title, content } = item);
      if (item.hasOriginal) {
        originalFile = key + "." + title.split(".").at(-1).toLowerCase();
        files[originalFile] = () => attachmentBytes(ref.id);
        if (item.characters != null) {
          // Keep source and derived text out of model history until requested.
          const outline = content && /\.html?$/.test(originalFile) ? key + ".outline.txt" : null;
          if (outline) files[outline] = content;
          list.push({
            title, file: originalFile, characters: item.characters,
            ...(outline && { outline_file: outline }),
            ...(/\.(csv|tsv)$/.test(originalFile) && { originalFile }),
            ...(ref.historyOnly && { historyOnly: true }),
          });
          continue;
        }
      }
      file = originalFile && /\.(csv|tsv)$/.test(originalFile) ? originalFile : key + ".txt";
    } else if (ref.kind === "file") {
      const source = resolveFile(docs, ref);
      if (!source) fault("引用的文件已删除，请移除引用后重试", 409);
      const key = fileKey(ref);
      if (seen.has(key)) continue;
      seen.add(key);
      title = source.title;
      const imageIds = new Set();
      content = images.projectHtml(source.content || "", id => imageIds.add(id));
      const reader = { id: ref.id, ...(ref.version !== undefined && { version: ref.version, file: ref.file }) };
      const tool = onlineReader(source.type);
      const reference = { title, type: source.type, [tool]: tool === "list_online_files" ? {parent_id:ref.id} : reader };
      if (imageIds.size) reference.image_ids = [...imageIds];
      if (!ref.historyOnly && content.length <= remaining) {
        reference.content = content;
        remaining -= content.length;
      }
      list.push(reference);
      continue;
    } else {
      if (typeof ref.text !== "string") fault("选区引用缺少正文");
      title = String(ref.title || "Selection");
      content = ref.text.slice(0, 12000);
      list.push({ title, content });
      continue;
    }
    if (file !== originalFile) files[file] = content;
    const reference = { title, file, ...(originalFile && { originalFile }), ...(ref.historyOnly && { historyOnly: true }) };
    if (!ref.historyOnly && content.length <= remaining) {
      reference[file === originalFile ? "preview" : "content"] = content;
      remaining -= content.length;
    }
    list.push(reference);
  }
  const hasTableUpload = list.some(ref => !ref.historyOnly && /\.(?:csv|tsv|xlsx?)$/i.test(ref.originalFile));
  return { list, pictures, hasTableUpload };
}
