import { DatabaseSync } from "node:sqlite";
import {
  randomBytes,
  createHash,
  scryptSync,
  timingSafeEqual,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
process.umask(0o077);
export const directory = path.resolve(
  process.env.XUYE_DATA ||
    fileURLToPath(new URL("../.private", import.meta.url)),
);
const databasePath = path.join(directory, "workspace.sqlite");
const keyPath = path.join(directory, "master.key");
// An existing deployment must not accidentally initialize an empty workspace
// on the underlying filesystem when its data volume is missing.
const requireExisting = process.env.XUYE_REQUIRE_EXISTING_DATA === "1";
if (requireExisting) {
  const file = fs.statSync(databasePath, { throwIfNoEntry: false });
  if (!file?.isFile() || !file.size)
    throw Error("未找到已有的工作区数据库，请检查 XUYE_DATA 和数据盘挂载");
  if (!fs.statSync(keyPath, { throwIfNoEntry: false })?.isFile())
    throw Error("未找到已有的 master.key，请检查 XUYE_DATA 和数据盘挂载");
} else {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(keyPath)) fs.writeFileSync(keyPath, randomBytes(32), { mode: 0o600, flag: "wx" });
}
const key = fs.readFileSync(keyPath);
if (key.length !== 32) throw Error("工作区 master.key 长度无效，请检查数据目录");
export const db = new DatabaseSync(databasePath);
if (requireExisting && !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='state'").get())
  throw Error("未找到工作区数据表，请检查 XUYE_DATA 和数据盘挂载");
db.exec(`PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
PRAGMA journal_size_limit=16777216;
CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY,v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY,revision INTEGER NOT NULL,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shares(token TEXT PRIMARY KEY,doc TEXT NOT NULL,version INTEGER NOT NULL,title TEXT NOT NULL,html TEXT NOT NULL,prd TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,UNIQUE(doc,version));`);
transaction(() => {
  db.exec(`DROP TABLE IF EXISTS prd_comments;
    DROP TABLE IF EXISTS comments;
    DELETE FROM config WHERE k='prd_comments_v1';`);
});

export function transaction(fn, { readOnly = false } = {}) {
  db.exec(readOnly ? "BEGIN" : "BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite can already have rolled back on SQLITE_FULL or SQLITE_IOERR.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
export const setting = (k) =>
  db.prepare("SELECT v FROM config WHERE k=?").get(k)?.v;
export const set = (k, v) =>
  db.prepare("INSERT OR REPLACE INTO config VALUES(?,?)").run(k, v);
export const token = () => randomBytes(32).toString("base64url");
const hash = (v) => createHash("sha256").update(v).digest("hex");
export function fault(message, status = 400, clientCode) {
  throw Object.assign(new Error(message), { status, clientCode });
}
export function storageFault(error) {
  // The low byte identifies the primary SQLite error, including extended
  // codes such as IOERR_WRITE. Never send the OS message or a path to clients.
  const code = error.code === "ERR_SQLITE_ERROR" ? error.errcode & 255 : 0;
  if (code === 13 || error.code === "ENOSPC" || error.code === "EDQUOT")
    return { error: "服务器存储空间不足，请保留当前页面，释放空间后重试", code: "storage_full" };
  if ([8, 10, 11, 14].includes(code) || error.code === "EIO" || error.code === "EROFS")
    return { error: "服务器存储不可用，请保留当前页面并检查磁盘", code: "storage_unavailable" };
}
export function faultBody(error) {
  return storageFault(error) ?? {
    error: error.status ? error.message : "服务执行失败，请检查服务状态后重试",
    ...(error.clientCode && { code: error.clientCode }),
  };
}
const passwordRecord = (password) => {
  const salt = token();
  return salt + ":" + scryptSync(password, salt, 64).toString("hex");
};

if (!setting("username"))
  set("username", process.env.XUYE_USERNAME?.trim() || "admin");
if (!setting("password")) {
  const password = process.env.XUYE_PASSWORD || token().slice(0, 22);
  if (!process.env.XUYE_PASSWORD)
    fs.writeFileSync(
      path.join(directory, "首次登录密码.txt"),
      password + "\n",
      {
        mode: 0o600,
      },
    );
  set("password", passwordRecord(password));
}

export function login(username, password, remember) {
  if (
    typeof username !== "string" ||
    typeof password !== "string" ||
    !username.trim() ||
    !password
  )
    fault("请输入账号和密码");
  const [salt, expected] = setting("password").split(":");
  const passwordMatches = timingSafeEqual(
    Buffer.from(expected, "hex"),
    scryptSync(password, salt, 64),
  );
  if (!passwordMatches || username.trim() !== setting("username"))
    fault("账号或密码不正确", 401);
  const id = token(),
    seconds = (remember ? 30 : 1) * 86400;
  db.prepare("DELETE FROM sessions WHERE expires<=?").run(Date.now());
  db.prepare("INSERT INTO sessions VALUES(?,?)").run(
    hash(id),
    Date.now() + seconds * 1000,
  );
  return { id, seconds };
}
export function session(cookie) {
  const id = (cookie || "").match(/(?:^|;\s*)xuye=([\w-]{40,50})(?:;|$)/)?.[1];
  return (
    id &&
    db
      .prepare("SELECT token FROM sessions WHERE token=? AND expires>?")
      .get(hash(id), Date.now())?.token
  );
}
export function seal(value) {
  const iv = randomBytes(12),
    c = createCipheriv("aes-256-gcm", key, iv);
  return [
    iv,
    Buffer.concat([c.update(value, "utf8"), c.final()]),
    c.getAuthTag(),
  ]
    .map((b) => b.toString("base64"))
    .join(".");
}
export function unseal(value) {
  if (!value) return "";
  const [iv, c, tag] = value.split(".").map((s) => Buffer.from(s, "base64"));
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(c), d.final()]).toString();
}
