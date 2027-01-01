import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = mkdtempSync(join(tmpdir(), "papersail-records-"));
process.env.XUYE_DATA = root;
delete process.env.XUYE_REQUIRE_EXISTING_DATA;
const { db, faultBody } = await import("../server/storage.mjs");
const { workspaceRow, replaceWorkspace, invalidateWorkspace, workspaceIndex, expandWorkspace } =
  await import("../server/workspace/state.mjs");

const file = (id, html = "<p>Hello</p>") => ({ id, key: id, title: id, type: "文档", html });
const original = {
  docs: [file("a"), { ...file("b", "网页".repeat(9000)), type: "交互 HTML", pendingDelete: "s" }],
  chats: [{ id: "s", sourceId: "a", messages: [{ q: "问题", answer: "答复" }] }],
  pendingFiles: [{ ...file("c"), pendingCreate: "s" }],
  folders: [{ id: "f", key: "f", title: "folder", type: "文件夹" }],
  completionEnabled: true,
};
function reload() {
  invalidateWorkspace();
  return workspaceRow();
}
beforeEach(() => {
  invalidateWorkspace();
  db.exec("DELETE FROM workspace_records");
  db.prepare("INSERT OR REPLACE INTO state VALUES(1,?,?)").run(9, JSON.stringify(original));
});
after(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test("old workspaces upgrade atomically and later saves only touch changed records", () => {
  const { data } = workspaceRow();
  assert.deepEqual(data, original);
  const fail = () => { throw Error("simulated failure after record writes"); };
  assert.throws(() => replaceWorkspace(10, data, fail), /simulated failure/);
  assert.equal(db.prepare("SELECT count(*) n FROM workspace_records").get().n, 0);
  assert.deepEqual(reload(), { revision: 9, data: original });
  replaceWorkspace(10, data);
  const before = reload().data;
  assert.deepEqual(before, original);
  const input = workspaceIndex(before);
  input.docs[0] = file("a", "<p>Updated</p>");
  const updated = expandWorkspace(input, before);
  assert.equal(updated.docs[1], before.docs[1]);
  assert.equal(updated.chats[0], before.chats[0]);
  assert.equal(updated.pendingFiles[0], before.pendingFiles[0]);
  const writes = () => db.prepare("SELECT total_changes() n").get().n;
  const start = writes();
  replaceWorkspace(11, updated);
  assert.equal(writes() - start, 2); // one file plus manifest
  assert.deepEqual(reload().data, { ...original, docs: [input.docs[0], original.docs[1]] });
  const moved = workspaceIndex(workspaceRow().data);
  moved.docs[0].title = "重命名";
  moved.docs[0].parent = "f";
  moved.docs.reverse();
  moved.chats = [];
  const next = expandWorkspace(moved, workspaceRow().data);
  assert.equal(next.docs[0].pendingDelete, undefined);
  assert.equal(workspaceRow().data.docs[1].pendingDelete, "s");
  assert.throws(() => replaceWorkspace(12, next, fail), /simulated failure/);
  assert.equal(reload().data.docs[1].pendingDelete, "s");
  replaceWorkspace(12, next);
  assert.deepEqual(reload().data.docs.map(d => d.id), ["b", "a"]);
  assert.equal(workspaceRow().data.docs[1].parent, "f");
  assert.equal(workspaceRow().data.docs[1].title, "重命名");
  assert.equal(workspaceRow().data.pendingFiles, undefined);
  assert.equal(db.prepare("SELECT count(*) n FROM workspace_records").get().n, 3);
});

test("an out-of-space write preserves the last revision and reports the storage error", () => {
  replaceWorkspace(10, workspaceRow().data);
  const pages = db.prepare("PRAGMA page_count").get().page_count;
  db.exec("PRAGMA max_page_count=" + pages);
  try {
    const data = { ...original, docs: [file("a", "a".repeat(2 * 1024 * 1024))] };
    assert.throws(() => replaceWorkspace(11, data), e => faultBody(e).code === "storage_full");
    assert.equal(db.isTransaction, false);
    assert.deepEqual(workspaceRow(), { revision: 10, data: original });
    assert.deepEqual(reload(), { revision: 10, data: original });
    assert.equal(faultBody({code:"ERR_SQLITE_ERROR",errcode:778}).code, "storage_unavailable");
  } finally {
    db.exec("PRAGMA max_page_count=1000000");
  }
  replaceWorkspace(11, { ...original, completionEnabled: false });
  assert.equal(reload().data.completionEnabled, false);
});

test("a concurrent writer cannot replace records under a stale revision", () => {
  replaceWorkspace(10, workspaceRow().data);
  const other = new DatabaseSync(join(root, "workspace.sqlite"));
  try {
    other.exec("UPDATE state SET revision=11 WHERE id=1");
    assert.throws(() => replaceWorkspace(11, { ...original, docs: [] }), e => faultBody(e).code === "workspace_revision");
    assert.deepEqual(workspaceRow(), { revision: 11, data: original });
  } finally { other.close(); }
});

test("an abrupt exit during migration or a later edit never exposes a partial workspace", () => {
  const mod = new URL("../server/workspace/records.mjs", import.meta.url);
  for (const revision of [9, 10]) {
    if (revision === 10) replaceWorkspace(10, workspaceRow().data);
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", [
      'import { workspaceRow, replaceWorkspace } from '+JSON.stringify(mod.href)+';',
      'const {revision, data} = workspaceRow();',
      'const docs = [{ ...data.docs[0], html: "x".repeat(3 * 1024 * 1024) }];',
      'replaceWorkspace(revision+1, {...data, docs}, () => process.exit(44));'
    ].join("\n")], { encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, 44, result.stderr);
    assert.deepEqual(reload(), { revision, data: original });
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  }
});

test("an installed workspace fails closed if the volume, key or schema is missing", () => {
  const isolated = join(root, "unmounted");
  const path = join(isolated, "workspace.sqlite");
  const key = join(isolated, "master.key");
  const url = new URL("../server/storage.mjs", import.meta.url);
  const launch = dir => spawnSync(process.execPath, ["--input-type=module", "-e",
    'import { db } from '+JSON.stringify(url.href)+'; db.close();'], {
    encoding: "utf8", timeout: 10000,
    env: { ...process.env, XUYE_DATA: dir, XUYE_REQUIRE_EXISTING_DATA: "1" },
  });
  function rejects(pattern) {
    const result = launch(isolated);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
  }
  rejects(/工作区数据库/);
  assert.equal(existsSync(isolated), false);
  mkdirSync(isolated);
  writeFileSync(path, "");
  rejects(/工作区数据库/);
  const other = new DatabaseSync(path);
  other.exec("CREATE TABLE other (id INTEGER)");
  other.close();
  rejects(/master.key/);
  assert.equal(existsSync(key), false);
  writeFileSync(key, Buffer.alloc(16));
  rejects(/长度无效/);
  writeFileSync(key, Buffer.alloc(32));
  rejects(/工作区数据表/);
  const valid = launch(root);
  assert.equal(valid.status, 0, valid.stderr);
});
