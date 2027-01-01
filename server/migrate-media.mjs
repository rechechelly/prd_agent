// Run with the server stopped for --apply. Import no application modules that
// initialize or upgrade the database during a read-only inspection.
import { DatabaseSync, backup } from "node:sqlite";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { imageMime, putImage, resourceName } from "./attachments/image-files.mjs";
import { replaceInlineImages } from "./attachments/inline-images.mjs";
import { storedDocumentType } from "../shared/workspace-files.mjs";

export async function migrateMedia(directory, origin, apply = false) {
  if (!directory || !origin) throw Error("Set XUYE_DATA and XUYE_ORIGIN explicitly.");
  const site = new URL(origin);
  if (!/^https?:$/.test(site.protocol) || site.username || site.password || site.search || site.hash)
    throw Error("Expected the public URL of this installation.");
  const prefix = site.href.replace(/\/+$/, "") + "/api/resources/";
  const file = path.join(directory, "workspace.sqlite");
  if (!(await fs.stat(file)).isFile()) throw Error("Workspace database missing");
  const db = new DatabaseSync(file, {readOnly:!apply});
  const root = path.join(directory, "resources");
  const result = {apply, documents:0, html:0, extra:0, references:0, attachments:0, unique:0, bytesSavedInMarkup:0};
  try {
    if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") throw Error("Database integrity check failed");
    if (apply) {
      const dir = await fs.mkdtemp(path.join(directory, ".before-media-"));
      result.backup = path.join(dir, "workspace.sqlite");
      await backup(db, result.backup);
      const copy = new DatabaseSync(result.backup, {readOnly:true});
      try {
        if (copy.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") throw Error("Backup verification failed");
      } finally { copy.close(); }
    }
    db.exec(apply ? "BEGIN IMMEDIATE" : "BEGIN");
    const table = name => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
    const key = db.prepare("SELECT v FROM config WHERE k='image_resource_key'").get()?.v;
    const secret = key || randomBytes(32).toString("base64url");
    const pending = new Map(), installed = new Set();
    const stage = bytes => {
      const name = resourceName(bytes, secret);
      if (!installed.has(name)) pending.set(name, bytes);
      return name;
    };
    async function flush() {
      for (const [name,bytes] of pending) {
        if (apply) {
          await putImage(root, name, bytes);
          const saved = await fs.readFile(path.join(root, "images", name));
          if (!saved.equals(bytes)) throw Error("Image verification failed");
        }
        installed.add(name);
      }
      pending.clear();
    }
    function field(row, name, count = "extra") {
      const source = row?.[name];
      if (typeof source !== "string") return;
      const body = replaceInlineImages(source, bytes => {
        result.references++;
        return prefix + stage(bytes);
      });
      if (body === source) return;
      result[count]++;
      result.bytesSavedInMarkup += Buffer.byteLength(source) - Buffer.byteLength(body);
      row[name] = body;
    }
    function parts(item) { field(item, "html"); field(item, "prd"); }
    function convert(doc, pendingDelivery = false) {
      const type = storedDocumentType(doc.type);
      if (type === "文档" || type === "交互 HTML") {
        field(doc, "html", pendingDelivery ? "extra" : type === "交互 HTML" ? "html" : "documents");
        for (const review of doc.externalReviews || []) {
          field(review, "base");
          field(review, "proposed");
        }
      }
      for (const output of doc.outputs || []) parts(output);
    }
    const state = db.prepare("SELECT revision,json_extract(body,'$.storage') storage FROM state WHERE id=1").get();
    const split = state?.storage === "records-v1";
    const updates = [];
    if (state) {
      // Filter in SQLite. Large spreadsheet JSON and chat histories stay out
      // of the JS heap. Never search and replace arbitrary database text.
      const rows = split ? db.prepare("SELECT collection,id,body FROM workspace_records WHERE collection IN ('docs','pendingFiles') AND body LIKE '%data:image/%'") :
        db.prepare("SELECT key AS idx,value AS body FROM json_each((SELECT body FROM state WHERE id=1),?) WHERE value LIKE '%data:image/%'");
      for (const key of split ? [null] : ["docs","pendingFiles"]) {
        for (const row of key ? rows.iterate("$." + key) : rows.iterate()) {
          const doc = JSON.parse(row.body);
          const before = result.references;
          convert(doc);
          if (before !== result.references) {
            await flush();
            updates.push({key,idx:row.idx,collection:row.collection,id:row.id,body:JSON.stringify(doc)});
          }
        }
      }
    }
    if (apply && updates.length) {
      if (split) {
        const update = db.prepare("UPDATE workspace_records SET body=? WHERE collection=? AND id=?");
        for (const row of updates) update.run(row.body, row.collection, row.id);
      } else {
        for (let start = 0; start < updates.length; start += 100) {
          const batch = updates.slice(start, start + 100);
          const args = batch.map(() => "?,json(?)").join(",");
          db.prepare("UPDATE state SET body=json_replace(body," + args + ") WHERE id=1")
            .run(...batch.flatMap(r => ["$." + r.key + "[" + r.idx + "]",r.body]));
        }
      }
      db.exec("UPDATE state SET revision=revision+1 WHERE id=1");
    }
    if (table("shares")) {
      for (const row of db.prepare("SELECT token,prd,html FROM shares WHERE prd LIKE '%data:image/%' OR html LIKE '%data:image/%'").all()) {
        const before = result.references;
        parts(row);
        await flush();
        if (apply && result.references !== before)
          db.prepare("UPDATE shares SET prd=?,html=?,revision=revision+1 WHERE token=?").run(row.prd,row.html,row.token);
      }
    }
    if (table("pending_deliveries")) {
      for (const row of db.prepare("SELECT run,content FROM pending_deliveries WHERE content LIKE '%data:image/%'").all()) {
        const before = result.references;
        const doc = JSON.parse(row.content);
        parts(doc);
        for (const item of doc.files || []) convert(item, true);
        for (const item of doc.changes || []) { parts(item); parts(item.base); }
        await flush();
        if (apply && result.references !== before)
          db.prepare("UPDATE pending_deliveries SET content=? WHERE run=?").run(JSON.stringify(doc),row.run);
      }
    }
    if (table("chat_images")) {
      const hasName = db.prepare("PRAGMA table_info(chat_images)").all().some(col=>col.name==="resource_name");
      if (apply && !hasName) db.exec("ALTER TABLE chat_images ADD COLUMN resource_name TEXT");
      const read = db.prepare("SELECT bytes FROM chat_images WHERE id=?");
      for (const {id} of db.prepare("SELECT id FROM chat_images WHERE length(bytes)>0").all()) {
        const bytes = Buffer.from(read.get(id).bytes);
        const mime = imageMime(bytes);
        if (!mime) throw Error("Unrecognized image attachment. Original database retained.");
        const name = stage(bytes);
        await flush();
        if (apply) db.prepare("UPDATE chat_images SET resource_name=?,mime=?,bytes=X'' WHERE id=?").run(name,mime,id);
        result.attachments++;
      }
    }
    if (apply && !key && installed.size) db.prepare("INSERT INTO config VALUES('image_resource_key',?)").run(secret);
    result.unique = installed.size;
    db.exec("COMMIT");
    return result;
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
  }
}

if (import.meta.main) {
  process.umask(0o077);
  const flag = process.argv[2] || "--check";
  if (!["--check","--apply"].includes(flag)) throw Error("Use --check or --apply.");
  console.log(JSON.stringify(await migrateMedia(process.env.XUYE_DATA, process.env.XUYE_ORIGIN, flag === "--apply")));
}
