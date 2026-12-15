import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const directory = await mkdtemp(path.join(tmpdir(), "papersail-file-tools-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { onlineWorkspace, contentVersion } = await import("../server/workspace/online-files.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

function tools(nodes, scope) {
  const workspace = onlineWorkspace(nodes, nodes[0].id);
  const [write, read, edit] = onlineFileTools(workspace, scope);
  return { workspace, write, read, edit };
}

async function call(tool, args) {
  const result = await tool.execute(args);
  const text = result.output[0].text;
  assert.equal(result.isError, false, text.slice(0, 250));
  assert.ok(Buffer.byteLength(text) <= (tool.outputLimits?.maxBytes ?? Infinity));
  return JSON.parse(text);
}

const title = "算力服务器管理-原型.html";
const html = { type: "html", parent_id: null, title, content: "<main>v1</main>" };

test("names are scoped to immediate parent and canonical type, including pending files", async () => {
  const { workspace, write, read, edit } = tools([
    { id: "original", type: "HTML", title, html: "previous" },
    { id: "folder", type: "文件夹", title },
  ]);
  const [{ id }, child] = await call(write, { list: [
    { ...html, type: "document" }, { ...html, parent_id: "folder" },
  ] });
  assert.notEqual(id, child.id);
  assert.equal((await call(write, { ...html, parent_id: "folder" })).id, child.id);
  assert.equal(workspace.entries.length, 2);
  const duplicate = await write.execute({ ...html, parent_id: "folder", content: "revised" });
  assert.ok(duplicate.isError);
  assert.ok(duplicate.output[0].text.includes(child.id));
  const conflict = await write.execute(html);
  assert.ok(conflict.isError);
  assert.match(conflict.output[0].text, /original/);
  const next = await call(edit, { id: child.id, base_version: child.content_version, replace_all: true, content: "revised" });
  const updated = await call(read, { id: child.id });
  assert.equal(updated.content, "revised");
  assert.equal(next.content_version, updated.content_version);
  assert.equal(next.length, updated.length);
  assert.equal(workspace.target("original").html, "previous");
});

test("move and rename allow other types but reject duplicate document aliases and roll back failed batches", async () => {
  const { workspace, edit, write } = tools([
    { id: "doc", title, type: "需求文档" },
    { id: "parent", title: "父级", type: "文件夹" },
    { id: "page", title: "草稿", type: "交互 HTML", parent: "parent" },
    { id: "memo", title, type: "备忘录", parent: "parent" },
  ]);
  assert.equal((await edit.execute({ id: "page", title, parent_id: null })).isError, false);
  assert.equal((await edit.execute({ id: "memo", parent_id: null })).isError, true);
  assert.equal(workspace.target("memo").parent, "parent");
  const batch = await write.execute({ list: [{ title, type: "canvas", parent_id: null }, html] });
  assert.ok(batch.isError);
  assert.match(batch.output[0].text, /第 2 项.*同名/);
  assert.equal(workspace.entries.length, 0);
});

test("unpaged HTML and document reads return complete JSON, preserving explicit pages, search and batches", async () => {
  const source = "<html>" + "字".repeat(65442 - 13) + "</html>";
  const doc = "<p>" + "中文段落".repeat(25000) + "</p>";
  const { read, workspace } = tools([
    { id: "page", title, type: "交互 HTML", html: source },
    { id: "doc", title, type: "文档", html: doc },
  ]);
  const whole = await call(read, { id: "page" });
  assert.equal(whole.content.length, 65442);
  assert.equal(whole.content, source);
  assert.equal(whole.content_version, contentVersion(source));
  assert.equal(whole.next_offset, null);
  const batch = await call(read, { list: [{ id: "page" }, { id: "doc" }] });
  assert.deepEqual(batch.map(r => r.content), [source, doc]);
  assert.equal((await call(read, { id: "doc" })).content, doc);
  const status = await workspace.saveDocumentHtml("doc", batch[1].content_version, "<p>new</p>");
  assert.equal(typeof status, "string");
  const page = await call(read, { id: "page", offset: 31200, limit: 3000 });
  assert.equal(page.content, source.slice(31200, 34200));
  assert.equal(page.next_offset, 34200);
  assert.equal((await call(read, { id: "page", limit: 6 })).content, "<html>");
  assert.equal((await call(read, { id: "page", offset: 65435 })).content, "</html>");
  assert.equal((await call(read, { id: "page", search: "</html>" })).matches[0].offset, 65435);
});

test("source reads honor only caller pagination, including large multi-byte batches and selections", async () => {
  const source = "长文本".repeat(300000) + "end";
  const fragment = source.slice(500000);
  const { read } = tools([{ id: "large", type: "文档", html: source }], {
    fileId: "large", read: () => fragment,
  });
  const whole = await call(read, { id: "large" });
  assert.equal(whole.content, source);
  assert.equal(whole.next_offset, null);
  const [tail, page, selection] = await call(read, { id: "large", list: [
    { offset: 10 }, { offset: 100, limit: 150000 }, { selection: true },
  ] });
  assert.equal(tail.content, source.slice(10));
  assert.equal(tail.next_offset, null);
  assert.equal(page.content, source.slice(100, 150100));
  assert.equal(page.next_offset, 150100);
  assert.equal(selection.content, fragment);
  assert.equal(selection.next_offset, null);
  assert.equal((await read.execute({ id: "large", limit: 0 })).isError, true);
});

test("explicit workbook and embedded table ranges keep long cell text", async () => {
  const value = "表格".repeat(12000);
  const sheet = { id: "s", name: "Sheet1", cells: { A1: { value }, B1: { value } } };
  const { read } = tools([
    { id: "doc", type: "文档", html: "<table><tr><td>" + value + "</td></tr></table>" },
    { id: "book", type: "表格", workbook: { sheets: [sheet] } },
  ]);
  const [doc, book] = await call(read, { list: [
    { id: "doc", table: "T1", range: "A1" },
    { id: "book", sheet: "s", range: "A1:B1",
      evaluate: [{ name: "one", formula: "=A1" }, { name: "two", formula: "=B1" }] },
  ] });
  assert.equal(doc.cells[0].text, value);
  assert.deepEqual(book.cells.map(c => c.value), [value, value]);
  assert.deepEqual(book.results.map(c => c.value), [value, value]);
});
