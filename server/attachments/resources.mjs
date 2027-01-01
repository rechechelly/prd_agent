import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { MAX_VIDEO_BYTES, VIDEO_ID_PATTERN, VIDEO_TYPES } from "../../shared/document-video.mjs";
import { fault } from "../storage.mjs";
import { imageMime, readFlags, safeIcon } from "./image-files.mjs";
import { imageDirectory, imagePrefix, resourceDirectory } from "./image-store.mjs";

export const videoDirectory = path.join(resourceDirectory, "videos");
const webmDocType = Buffer.from("4282847765626d", "hex");

// The stored file contains only the original bytes. Derive its type independently
// of file names, document attributes and request headers.
async function resourceMime(file, size) {
  const header = Buffer.alloc(Math.min(4096, size));
  const { bytesRead } = await file.read(header, 0, header.length, 0);
  const image = imageMime(header);
  if (image || bytesRead < 12) return image;
  if (header.readUInt32BE(0) === 0x1a45dfa3 && header.includes(webmDocType)) return VIDEO_TYPES.webm;
  const boxSize = header.readUInt32BE(0);
  if (boxSize < 16 || boxSize > size || header.toString("latin1", 4, 8) !== "ftyp") return;
  const brand = header.toString("latin1", 8, 12);
  if (brand === "qt  ") return VIDEO_TYPES.mov;
  if (/^(?:iso[m2-9]|mp4[12]|avc1|M4V[ HP]|MSNV|dash|cmf[cs])$/.test(brand)) return VIDEO_TYPES.mp4;
}

export async function uploadVideo(req) {
  const mime = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if ((req.headers["content-encoding"] || "identity") !== "identity")
    fault("请上传 MP4、WebM 或 MOV 视频", 415);
  return storeVideo(req, mime, Number(req.headers["content-length"]));
}

export async function storeVideo(stream, mime, length) {
  if (!Object.values(VIDEO_TYPES).includes(mime)) fault("请上传 MP4、WebM 或 MOV 视频", 415);
  function tooLarge() {
    stream.resume();
    fault("每个视频最多 128 MiB", 413);
  }
  if (length > MAX_VIDEO_BYTES) tooLarge();
  let size = 0;
  async function* chunks() {
    for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > MAX_VIDEO_BYTES) tooLarge();
      yield chunk;
    }
  }
  await fs.mkdir(videoDirectory, { recursive: true, mode: 0o700 });
  const id = randomBytes(32).toString("hex");
  const temporary = path.join(videoDirectory, "." + id + ".part");
  const file = await fs.open(temporary, "wx+", 0o600);
  try {
    await file.writeFile(chunks());
    if (!size) fault("视频文件为空");
    if (await resourceMime(file, size) !== mime) fault("视频格式无效或与文件类型不符", 415);
    await file.sync();
    await fs.rename(temporary, path.join(videoDirectory, id));
    return { id, url:imagePrefix + id, mime, size };
  } finally {
    await file.close();
    await fs.rm(temporary, { force: true });
  }
}

// Older versions stored both media types directly in resources/.
async function openResource(id, videoOnly = false) {
  if (!VIDEO_ID_PATTERN.test(id)) return;
  for (const root of videoOnly ? [videoDirectory, resourceDirectory] : [imageDirectory, videoDirectory, resourceDirectory]) {
    try { return await fs.open(path.join(root, id), readFlags); }
    catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ELOOP") throw error;
    }
  }
}

export async function isStoredImage(name) {
  const file = await openResource(name);
  if (!file) return false;
  try {
    const stat = await file.stat();
    return stat.isFile() && (await resourceMime(file, stat.size))?.startsWith("image/");
  } finally {
    await file.close();
  }
}

export async function isStoredVideo(id) {
  const file = await openResource(id, true);
  if (!file) return false;
  try {
    const stat = await file.stat();
    return stat.isFile() && stat.size <= MAX_VIDEO_BYTES &&
      Object.values(VIDEO_TYPES).includes(await resourceMime(file, stat.size));
  } finally {
    await file.close();
  }
}

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start <= end) return { start, end };
}

export async function serveResource(req, res, id, download) {
  const file = await openResource(id);
  if (!file) fault("资源不存在", 404);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) fault("资源不存在", 404);
    const { size } = stat;
    let mime = await resourceMime(file, size);
    if (!mime && size <= 1024 * 1024 && safeIcon(await file.readFile())) {
      mime = "image/svg+xml";
      res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'");
    }
    if (!mime) fault("资源不存在", 404);
    const etag = '"' + id + '"';
    res.setHeader("ETag", etag);
    res.setHeader("Accept-Ranges", "bytes");
    let range;
    if (req.headers.range && (!req.headers["if-range"] || req.headers["if-range"] === etag)) {
      range = byteRange(req.headers.range, size);
      if (!range) {
        res.writeHead(416, { "Content-Range": "bytes */" + size, "Content-Length": 0 });
        return res.end();
      }
      res.setHeader("Content-Range", "bytes " + range.start + "-" + range.end + "/" + size);
    }
    if (download) {
      const [kind, subtype] = mime.split("/");
      const ext = { quicktime: "mov", jpeg: "jpg" }[subtype] || subtype;
      res.setHeader("Content-Disposition", 'attachment; filename="' + kind + '-' + id.slice(0, 8) + '.' + ext + '"');
    }
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.writeHead(range ? 206 : 200, {
      "Content-Type": mime,
      "Content-Length": range ? range.end - range.start + 1 : size,
    });
    if (req.method === "HEAD") return res.end();
    await pipeline(file.createReadStream({ start: 0, ...range }), res);
  } finally {
    await file.close();
  }
}
