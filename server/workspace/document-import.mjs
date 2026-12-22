import { rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import { VIDEO_TYPES } from "../../shared/document-video.mjs";
import { embeddedImageId, imageDataUrl } from "../attachments/image-source.mjs";
import { imageMime, isStoredVideo, resourceDirectory, storeVideo } from "../attachments/resources.mjs";
import { checkOnlineFileSize } from "./online-files.mjs";
import { importedCells, loadImports } from "./table-import.mjs";

// Snapshot a task file through the same descriptor-safe reader as HTML and CSV.
// Never make the task path, or an arbitrary external URL, a document resource.
async function importMedia(workspace, path, video) {
  if (typeof path !== "string" || /^(?:\/|[a-z]+:)|[\\\0]/i.test(path) || path.split("/").includes(".."))
    throw Error("媒体文件请使用任务目录内的相对路径");
  if (!workspace.readImportFile) throw Error("当前环境无法读取任务文件");
  const type = VIDEO_TYPES[extname(path).slice(1).toLowerCase()];
  if (video && !type) throw Error("请使用 MP4、WebM 或 MOV 视频");
  const bytes = await workspace.readImportFile(path, {video});
  if (video) {
    const {id} = await storeVideo(Readable.from([bytes]), type, bytes.length);
    return {source:{video_id:id}, discard:() => rm(join(resourceDirectory, id), {force:true})};
  }
  const mime = imageMime(bytes);
  if (!mime || !workspace.registerImage) throw Error("请使用 PNG、JPEG、WebP 或 GIF 图片");
  checkOnlineFileSize(4 * Math.ceil(bytes.length / 3));
  const url = imageDataUrl({mime, bytes});
  const image_id = embeddedImageId(url);
  const discard = workspace.registerImage(image_id, () => url);
  return {source:{image_id}, size:url.length, discard};
}

export async function withDocumentOperations(workspace, operations, apply) {
  const imports = await loadImports(operations, workspace.readImportFile);
  const media = new Map(), resolved = [];
  const cleanup = () => Promise.allSettled([...media.values()].map(m => m.discard?.()));
  let imageBytes = 0;
  try {
    for (const op of operations) {
      const data = imports.get(op);
      if (data) {
        resolved.push({...op, data, ...(op.table !== "new" && {cells: importedCells(data, "cell")})});
        continue;
      }
      const video = op.op === "insert_video";
      if ((video || op.op === "insert_image") && op.path !== undefined) {
        const {path, ...fields} = op;
        const key = op.op + ":" + path;
        if (!media.has(key)) media.set(key, await importMedia(workspace, path, video));
        const {size = 0, source} = media.get(key);
        imageBytes += size;
        checkOnlineFileSize(imageBytes);
        resolved.push({...fields, ...source});
        continue;
      }
      if (video && !await isStoredVideo(op.video_id)) throw Error("请使用已上传视频的 video_id。");
      resolved.push(op);
    }
    const result = await apply(resolved);
    if (media.size) workspace.onRollback?.(cleanup);
    return result;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
