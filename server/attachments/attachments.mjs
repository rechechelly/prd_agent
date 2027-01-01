import { imagePrefix, readImage, storeImage } from "./image-store.mjs";
import { isUtf8 } from "node:buffer";
import { fork } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { db, fault } from "../storage.mjs";
import { maxAttachmentBytes } from "../../shared/assistant-context.mjs";
import { decodeDelimited } from "../../shared/delimited.mjs";
import { PASTE_ATTACHMENT_THRESHOLD, TEXT_ATTACHMENT_EXTENSIONS } from "../../shared/pasted-text.mjs";

db.exec(
  "CREATE TABLE IF NOT EXISTS chat_attachments(id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL)",
);
db.exec(
  "CREATE TABLE IF NOT EXISTS chat_images(id TEXT PRIMARY KEY, title TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL, resource_name TEXT)",
);
const attachmentColumns = db.prepare("PRAGMA table_info(chat_attachments)").all();
if (!attachmentColumns.some(col => col.name === "bytes"))
  db.exec("ALTER TABLE chat_attachments ADD COLUMN bytes BLOB");
if (!attachmentColumns.some(col => col.name === "characters"))
  db.exec("ALTER TABLE chat_attachments ADD COLUMN characters INTEGER");
if (!db.prepare("PRAGMA table_info(chat_images)").all().some(col => col.name === "resource_name"))
  db.exec("ALTER TABLE chat_images ADD COLUMN resource_name TEXT");

export function attachmentBytes(id) {
  return db.prepare("SELECT bytes FROM chat_attachments WHERE id=?").get(id)?.bytes;
}
export function textAttachment(id) {
  const item = attachment(id);
  const delimited = /\.(csv|tsv)$/i.test(item.title);
  if (!item.hasOriginal || (item.characters == null && !delimited))
    fault("找不到此文本附件，请重新上传", 404);
  const bytes = attachmentBytes(id);
  // Ordinary table uploads may be UTF-16 or GB18030. Pasted text is already UTF-8.
  return item.characters == null ? decodeDelimited(bytes) : bytes;
}
export async function imageAttachment(id, metadataOnly = false) {
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) fault("图片引用无效");
  const row = db.prepare("SELECT title,mime,resource_name FROM chat_images WHERE id=?").get(id);
  if (!row) fault("找不到这张图片，请重新粘贴", 404);
  let name = row.resource_name;
  if (!name) {
    // Keep legacy attachment handles valid. Release the BLOB only after the file is durable.
    const legacy = db.prepare("SELECT bytes FROM chat_images WHERE id=?").get(id);
    ({name} = await storeImage(Buffer.from(legacy.bytes)));
    db.prepare("UPDATE chat_images SET resource_name=?, bytes=X'' WHERE id=? AND resource_name IS NULL")
      .run(name, id);
  }
  return { name, url:imagePrefix + name, title:row.title, mime:row.mime,
    ...(!metadataOnly && {bytes:await readImage(name)}) };
}
export function attachment(id) {
  if (typeof id !== "string") fault("附件引用无效");
  const item = db
    .prepare("SELECT title,content,characters,bytes IS NOT NULL AS hasOriginal FROM chat_attachments WHERE id=?")
    .get(id);
  if (!item) fault("找不到此附件，请重新上传", 404);
  return item;
}
export async function extract(ext, bytes, table) {
  const child = fork(new URL("./attachment-parser.mjs", import.meta.url), [], {
    serialization: "advanced",
    execArgv: ["--max-old-space-size=384"],
    env: {},
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => child.kill("SIGKILL"), ext === "html" || ext === "htm" ? 3000 : 45000);
      child.once("close", () => {
        clearTimeout(timer);
        reject(Error("附件解析中断或超时，请拆分文件后重试。"));
      });
      child.once("error", reject);
      child.once("message", (msg) =>
        msg.error ? reject(Error(msg.error)) : resolve(msg.table ?? msg.text),
      );
      child.send({ ext, bytes, table }, (err) => {
        if (err) reject(err);
      });
    });
  } catch (e) {
    fault(e.message, 422);
  } finally {
    child.kill();
  }
}
export async function uploadBytes(req) {
  if (Number(req.headers["content-length"]) > maxAttachmentBytes) fault("每个附件最多 50 MB", 413);
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxAttachmentBytes) fault("每个附件最多 50 MB", 413);
    parts.push(chunk);
  }
  if (!size) fault("文件为空");
  return Buffer.concat(parts);
}

export async function uploadAttachment(req, title, pasted = false) {
  const image =
    req.headers["content-type"]?.startsWith("image/") ||
    /\.(png|jpe?g|webp|gif)$/i.test(title);
  const ext = title?.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  const source = TEXT_ATTACHMENT_EXTENSIONS.includes(ext) || (pasted && (ext === "csv" || ext === "tsv"));
  if (
    !title ||
    title.length > 255 ||
    (!image && !source && !/\.(pdf|docx?|xlsx?|csv|tsv)$/i.test(title))
  )
    fault("支持图片、PDF、Word、Excel、CSV、TSV 和纯文本或源码文件", 415);
  const bytes = await uploadBytes(req);
  if (source && !image) {
    if (!isUtf8(bytes) || bytes.includes(0))
      fault("文本附件需要使用 UTF-8 编码，且不能包含空字符", 422);
    // Each paste has its own lifetime. Forks share this ID, independent drafts do not.
    const id = randomBytes(32).toString("hex");
    const sourceText = bytes.toString("utf8");
    const characters = sourceText.length;
    // Parse a large captured page once, off the request thread. An optional
    // index must never prevent the original attachment from being available.
    const capturedPage = (ext === "html" || ext === "htm") && characters > PASTE_ATTACHMENT_THRESHOLD &&
      bytes.length <= 4 * 1024 * 1024 && /<(?:html|body)\b/i.test(sourceText.slice(0, PASTE_ATTACHMENT_THRESHOLD));
    const outline = capturedPage ? await extract(ext, bytes).catch(() => "") : "";
    db.prepare("INSERT INTO chat_attachments(id,title,content,bytes,characters) VALUES(?,?,?,?,?)")
      .run(id, title, outline, bytes, characters);
    return { kind: "upload", id, title, characters };
  }
  const id = createHash("sha256")
    .update(title)
    .update("\0")
    .update(bytes)
    .digest("hex");
  if (image) {
    const stored = await storeImage(bytes);
    db.prepare(`INSERT INTO chat_images(id,title,mime,bytes,resource_name) VALUES(?,?,?,X'',?)
      ON CONFLICT(id) DO UPDATE SET bytes=X'',resource_name=excluded.resource_name`)
      .run(id, title, stored.mime, stored.name);
    return { kind: "image", id, title, image_url:stored.url };
  }
  if (!db.prepare("SELECT 1 FROM chat_attachments WHERE id=?").get(id)) {
    const text = await extract(ext, bytes);
    db.prepare("INSERT OR IGNORE INTO chat_attachments(id,title,content,bytes) VALUES(?,?,?,?)").run(id, title, text, bytes);
  } else {
    db.prepare("UPDATE chat_attachments SET bytes=? WHERE id=? AND bytes IS NULL").run(bytes, id);
  }
  return { kind: "upload", id, title };
}
