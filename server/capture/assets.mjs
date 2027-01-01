import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { imageMime } from "../attachments/image-files.mjs";
import { directory, fault } from "../storage.mjs";

// A capture is a self-contained directory. Its URLs never resolve to uploads,
// document resources, or even a file belonging to another capture.
export const captureDirectory = path.join(directory, "web-captures");
export const capturePath = "/api/web-captures/";
const batchPattern = /^\d{4}-\d\d-\d\d-[a-f0-9]{48}$/;
const filePattern = /^[a-f0-9]{64}\.([a-z0-9]+)$/;
const types = new Map(Object.entries({
  png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  ico: "image/x-icon", svg: "image/svg+xml", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  js: "application/javascript", css: "text/css",
}));
const maxBytes = 10 * 1024 * 1024;
const maxOutlineBytes = 32 * 1024;
const notFound = () => fault("资源不存在", 404);
const outlineName = html => createHash("sha256").update(html).digest("hex") + ".outline";

function extension(bytes) {
  const mime = imageMime(bytes);
  if (mime) return mime === "image/jpeg" ? "jpg" : mime.slice(6);
  if (bytes.length < 4) return;
  const signature = bytes.toString("latin1", 0, 4);
  if (signature === "wOFF") return "woff";
  if (signature === "wOF2") return "woff2";
  if (signature === "OTTO") return "otf";
  if (bytes.readUInt32BE() === 0x10000) return "ttf";
  if (bytes.readUInt32BE() === 0x100) return "ico";
  if (/^ftypavi[fs]$/.test(bytes.toString("latin1", 4, 12))) return "avif";
  // Never serve HTML or active XML as SVG. Direct navigation is sandboxed too.
  const head = bytes.toString("utf8", 0, 4096).replace(/<!--[\s\S]*?-->/g, "");
  if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s/>]/i.test(head)) return;
  const xml = bytes.toString("utf8");
  if (!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<(?:[\w.-]+:)?(?:script|foreignObject)\b|\son[\w-]+\s*=|javascript\s*:/i.test(xml))
    return "svg";
}

async function checkDirectory(folder) {
  if (!(await fs.lstat(folder)).isDirectory()) notFound();
}

export async function saveCapture(origin, snapshot) {
  const batch = new Date().toISOString().slice(0, 10) + "-" + randomBytes(24).toString("hex");
  const base = origin + capturePath + batch + "/";
  const files = new Map();
  let bytes = 0;
  function put(data, ext) {
    if (!Buffer.isBuffer(data) || !data.length) fault("图片格式无效", 415);
    if (data.length > maxBytes) fault("网页过大，无法保存", 413);
    const hash = createHash("sha256").update(data).digest("hex");
    if (!ext) fault("图片格式无效", 415);
    const name = hash + "." + ext;
    if (files.has(name)) return base + name;
    bytes += data.length;
    if (files.size >= 500 || bytes > 50 * 1024 * 1024) fault("网页过大，无法保存", 413);
    files.set(name, { name, data });
    return base + name;
  }
  async function store(data) {
    return put(data, Buffer.isBuffer(data) && data.length <= maxBytes && extension(data));
  }
  const { outline, ...result } = await snapshot(store, {
    base,
    script: text => put(Buffer.from(text), "js"),
    style: text => put(Buffer.from(text), "css"),
    read(url) {
      if (!url.startsWith(base)) return;
      const file = files.get(url.slice(base.length));
      if (file) return { body: file.data, contentType: types.get(file.name.split(".").pop()) };
    },
    reset() { files.clear(); bytes = 0; },
  }) ?? {};
  if (!result?.html?.trim()) fault("网页捕获失败，请重试", 422);
  if (Buffer.byteLength(result.html) > 12_000_000) fault("网页过大，无法保存", 413);
  // Keep the compact offline DOM next to the replay resources, outside the
  // editable HTML and outside the list of file types the HTTP route serves.
  if (outline?.content && files.size) {
    const data = Buffer.from(JSON.stringify(outline));
    const name = outlineName(result.html);
    if (data.length <= maxOutlineBytes && files.size < 500 && bytes + data.length <= 50 * 1024 * 1024)
      files.set(name, { name, data });
  }
  if (files.size) {
    await fs.mkdir(captureDirectory, { recursive: true, mode: 0o700 });
    await checkDirectory(captureDirectory);
    const stage = await fs.mkdtemp(path.join(captureDirectory, ".saving-"));
    try {
      for (const { name, data } of files.values())
        await fs.writeFile(path.join(stage, name), data, { flag: "wx", mode: 0o600 });
      await fs.rename(stage, path.join(captureDirectory, batch));
    } catch (error) {
      await fs.rm(stage, { recursive: true, force: true });
      throw error;
    }
  }
  return result;
}

async function storedBytes(batch, name, limit) {
  const folder = path.join(captureDirectory, batch);
  await checkDirectory(captureDirectory);
  await checkDirectory(folder);
  const file = await fs.open(path.join(folder, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) notFound();
    return await file.readFile();
  } finally {
    await file.close();
  }
}

// Only an exact copy of the saved source can reuse this sample. A new draft
// or a manually cleared capture directory simply has no stored sample.
export async function captureOutline(html) {
  const batch = /\/api\/web-captures\/([^/]+)\//.exec(html.slice(0, 2048))?.[1];
  if (!batchPattern.test(batch)) return;
  try {
    const data = await storedBytes(batch, outlineName(html), maxOutlineBytes);
    const sample = JSON.parse(data.toString("utf8"));
    if (typeof sample?.content === "string" && sample.content.length <= 10000)
      return { content:sample.content, truncated:!!sample.truncated };
  } catch {
    // A preview is optional. Source reads never depend on a cached snapshot.
  }
}

export async function captureResource(key) {
  const [batch, name, ...extra] = key.split("/");
  const mime = types.get(filePattern.exec(name)?.[1]);
  if (extra.length || !batchPattern.test(batch) || !mime) notFound();
  try {
    const body = await storedBytes(batch, name, maxBytes);
    return { body, headers: {
      "Content-Type": mime, "Content-Length": String(body.length),
      "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": "*",
      "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
      "Cache-Control": "private, no-cache",
    } };
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) notFound();
    throw error;
  }
}
