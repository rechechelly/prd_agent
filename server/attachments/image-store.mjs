import fs from "node:fs/promises";
import path from "node:path";
import { directory, fault, set, setting, token } from "../storage.mjs";
import { origin } from "../address.mjs";
import { maxAttachmentBytes } from "../../shared/assistant-context.mjs";
import { imageMime, putImage, readFlags, resourceName, safeIcon } from "./image-files.mjs";

export const resourceDirectory = path.join(directory, "resources");
export const imageDirectory = path.join(resourceDirectory, "images");
export const imagePrefix = new URL(origin + "/api/resources/").href;
export const imageUrlPattern = new RegExp("^" + RegExp.escape(imagePrefix) + "[0-9a-f]{64}$");
const secret = setting("image_resource_key") || token();
if (!setting("image_resource_key")) set("image_resource_key", secret);
export const imageName = bytes => resourceName(bytes, secret);

export async function readImage(name) {
  if (!/^[a-f0-9]{64}$/.test(name)) fault("图片引用无效", 404);
  for (const root of [imageDirectory, resourceDirectory]) {
    const file = await fs.open(path.join(root, name), readFlags).catch(error => {
      if (error.code !== "ENOENT" && error.code !== "ELOOP") throw error;
    });
    if (!file) continue;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > maxAttachmentBytes) fault("图片资源不完整", 422);
      const bytes = await file.readFile();
      if (!imageMime(bytes) && !safeIcon(bytes)) fault("图片格式无效", 422);
      return bytes;
    } finally {
      await file.close();
    }
  }
  fault("图片资源不存在", 404);
}

export async function storeImage(bytes, { allowIcon = false } = {}) {
  if (bytes.length > maxAttachmentBytes) fault("每个附件最多 50 MB", 413);
  const mime = imageMime(bytes) || (allowIcon && safeIcon(bytes) && "image/svg+xml");
  if (!mime) fault("无法识别图片，请粘贴 PNG、JPEG、WebP 或 GIF 图片", 415);
  const name = imageName(bytes);
  await putImage(resourceDirectory, name, bytes);
  return {name, url:imagePrefix + name, mime, size:bytes.length};
}
