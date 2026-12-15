import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parseFragment } from "parse5";
import { set, setting, token } from "../storage.mjs";
import { imageMime, resourceDirectory } from "./resources.mjs";

// Deduplicate the same image without making its public URL guessable from the bytes.
const secret = setting("image_resource_key") || token();
if (!setting("image_resource_key")) set("image_resource_key", secret);

export async function imageResource(src) {
  if (typeof src !== "string") return;
  const match = /^data:image\/(?:png|jpeg|webp|gif);base64,/i.exec(src);
  if (!match) return;
  const bytes = Buffer.from(src.slice(match[0].length), "base64");
  if (!imageMime(bytes)) return;
  const id = createHmac("sha256", secret).update(bytes).digest("hex");
  const target = path.join(resourceDirectory, id);
  try {
    await fs.access(target);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await fs.mkdir(resourceDirectory, { recursive: true, mode: 0o700 });
    const temp = path.join(resourceDirectory, "." + randomUUID());
    try {
      await fs.writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
      await fs.rename(temp, target);
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  return id;
}

// Keep editor history and model image IDs intact. Only project the public document.
export async function publicDocument(data, base) {
  const key = ["document", "prd"].includes(data.kind) ? "content" : "prd";
  const html = data[key];
  if (!html || !/data:image\//i.test(html)) return data;
  const nodes = parseFragment(html, { sourceCodeLocationInfo: true }).childNodes;
  const edits = [];
  while (nodes.length) {
    const node = nodes.pop();
    if (node.childNodes) for (const child of node.childNodes) nodes.push(child);
    if (node.tagName !== "img") continue;
    const attr = node.sourceCodeLocation?.attrs?.src;
    if (!attr) continue;
    const id = await imageResource(node.attrs.find(a => a.name === "src")?.value);
    if (id) edits.push({ ...attr, src: base + "api/resources/" + id });
  }
  const chunks = [];
  let offset = 0;
  for (const edit of edits.sort((a,b) => a.startOffset - b.startOffset)) {
    chunks.push(html.slice(offset, edit.startOffset), 'src="' + edit.src + '"');
    offset = edit.endOffset;
  }
  return { ...data, [key]: chunks.join("") + html.slice(offset) };
}
