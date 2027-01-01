import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const pngHeader = Buffer.from("89504e470d0a1a0a", "hex");
export function imageMime(header) {
  if (header.subarray(0, 8).equals(pngHeader)) return "image/png";
  if (header[0] === 255 && header[1] === 216 && header[2] === 255) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(header.toString("latin1", 0, 6))) return "image/gif";
  if (header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8, 12) === "WEBP")
    return "image/webp";
}

// Static SVG icons are only imported from markup. They are never sent to a vision model.
export function safeIcon(bytes) {
  if (!bytes.length || bytes.length > 1024 * 1024) return false;
  const xml = bytes.toString("utf8");
  return /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s/>]/i.test(xml) &&
    !/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<(?:[\w.-]+:)?(?:script|foreignObject)\b|\son[\w-]+\s*=|javascript\s*:/i.test(xml);
}

export function decodeInlineImage(src) {
  if (typeof src !== "string") return;
  const head = /^data:image\/(png|jpe?g|webp|gif|svg\+xml)(?:;charset=[\w-]+)?(;base64)?,/i.exec(src);
  if (!head) return;
  const body = src.slice(head[0].length);
  if (!body) return;
  let bytes;
  if (head[2]) {
    if (/[^a-z0-9+/=\s]/i.test(body)) return;
    bytes = Buffer.from(body, "base64");
  } else if (head[1].toLowerCase() === "svg+xml") {
    try { bytes = Buffer.from(decodeURIComponent(body)); } catch { return; }
  } else return;
  if (head[1].toLowerCase() === "svg+xml") return safeIcon(bytes) ? bytes : undefined;
  if (imageMime(bytes)) return bytes;
}

// Use the same secret and path component as previously issued resource links.
export const resourceName = (bytes, secret) => createHmac("sha256", secret).update(bytes).digest("hex");
export const readFlags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;

// Install only complete files. Reuse matching flat resources without copying
// the bytes or invalidating a URL if a deployment needs to be rolled back.
export async function putImage(root, name, bytes) {
  const folder = path.join(root, "images");
  const target = path.join(folder, name);
  await fs.mkdir(folder, {recursive:true, mode:0o700});
  if (!(await fs.lstat(folder)).isDirectory()) throw Error("Invalid image directory");
  for (const file of [target, path.join(root, name)]) {
    const handle = await fs.open(file, readFlags).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!handle) continue;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== bytes.length || !(await handle.readFile()).equals(bytes))
        throw Error("Stored image does not match its resource name");
      if (file !== target) await fs.link(file, target).catch(error => {
        if (error.code !== "EEXIST") throw error;
      });
      return;
    } finally {
      await handle.close();
    }
  }
  const temp = path.join(folder, "." + randomUUID());
  try {
    await fs.writeFile(temp, bytes, { flag:"wx", mode:0o600, flush:true });
    await fs.rename(temp, target);
  } finally {
    await fs.rm(temp, {force:true});
  }
}
