import { fileKey, maxAttachmentBytes, resolveFile } from "../../shared/assistant-context.mjs";
import { attachment, attachmentBytes, imageAttachment } from "../attachments/attachments.mjs";
import { attachmentForModel } from "../attachments/model-images.mjs";
import { fault } from "../storage.mjs";
export async function prepareReferences(docs, refs, files, scope, model, images) {
  if (!Array.isArray(refs)) fault("引用格式有误");
  const list = [],
    pictures = [],
    seen = new Set();
  // Keep the initial message small. All selected sources remain readable in full.
  let remaining = 16000,
    pictureBytes = 0;
  for (const ref of refs) {
    if (!ref || typeof ref !== "object") fault("引用格式有误");
    let title, content, file, originalFile;
    if (ref.kind === "range") {
      if (ref.historyOnly || !scope) continue;
      const fragment = scope.fragment.slice(0, 4000);
      const truncated = fragment.length < scope.fragment.length;
      list.push({ title: ref.title, id: ref.id, start: ref.start, end: ref.end, unit: ref.cells ? "表格选区。fragment 是所选单元格的 JSON，cell 为坐标，header 为列名。要修改时，将 [{cell,text?,align?,calc?}] 序列化为 edit_online_file 的 content。计算可传 calc，例如 {cell:\"B3\",calc:{op:\"product\",refs:[\"B3\",2]}}。text 是新纯文本，align 可选 left/center/right。可只提交有变化的格。" : "UTF-16，原始源码，左闭右开",
        text: ref.text.slice(0, 2000), fragment, truncated,
        ...(truncated && { read_online_file: { id: scope.fileId, selection: true, offset: fragment.length } }) });
      continue;
    }
    if (ref.kind === "image") {
      const key = "upload-" + ref.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const image = imageAttachment(ref.id, ref.historyOnly);
      file = key + "." + image.mime.split("/")[1];
      list.push({
        title: image.title,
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
      }
      file = key + ".txt";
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
      const reference = { title, read_online_file: reader };
      if (imageIds.size) reference.image_ids = [...imageIds];
      if (!ref.historyOnly && content.length <= remaining) {
        reference.content = content;
        remaining -= content.length;
      }
      list.push(reference);
      continue;
    } else {
      if (typeof ref.text !== "string") fault("选区引用缺少正文");
      title = String(ref.title || "选区");
      content = ref.text.slice(0, 12000);
      list.push({ title, content });
      continue;
    }
    files[file] = content;
    const reference = { title, file, ...(originalFile && { originalFile }) };
    if (!ref.historyOnly && content.length <= remaining) {
      reference.content = content;
      remaining -= content.length;
    }
    list.push(reference);
  }
  return { list, pictures };
}
