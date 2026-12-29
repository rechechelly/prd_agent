import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-html-import-"));
process.env.XUYE_DATA = root;
const { db } = await import("../server/storage.mjs");
const { createStage, taskEnvironment } = await import("../server/runtime/task-environment.mjs");
const { onlineWorkspace, contentVersion } = await import("../server/workspace/online-files.mjs");
const { onlineSnapshots } = await import("../server/workspace/online-snapshots.mjs");
const { onlineImages } = await import("../server/workspace/online-images.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
after(async () => {
  db.close();
  await fs.rm(root, { recursive: true, force: true });
});

const page = { id: "page", title: "原型", type: "交互 HTML", html: "<main>before</main>" };
const doc = { id: "doc", title: "说明", type: "文档", html: "<p>before</p>" };
const create = { title: "模型广场.html", parent_id: null, import_file: "result.html" };
const replace = { id: page.id, replace_all: true, base_version: contentVersion(page.html), import_file: "result.html" };

async function fixture(identity, current) {
  const stage = await createStage();
  const { env, online, readImportFile } = await taskEnvironment(stage, {}, { mountForShell() {} }, false, identity);
  const workspace = onlineWorkspace([page, doc], page.id, current, { images: onlineImages(), readImportFile });
  workspace.snapshots = onlineSnapshots(online, workspace);
  const { write_online_html: write, read_online_html: read, edit_online_html: edit } =
    Object.fromEntries(onlineFileTools(workspace).map(tool => [tool.name, tool]));
  const local = name => path.resolve(env.cwd, name);
  const snapshot = receipt => fs.readFile(local(receipt.path), "utf8");
  return { workspace, online, local, snapshot, write, read, edit };
}

async function ok(tool, args) {
  const result = await tool.execute(args);
  assert.equal(result.isError, false, result.output[0].text.slice(0, 250));
  return JSON.parse(result.output[0].text);
}

async function fails(tool, args, reason) {
  const result = await tool.execute(args);
  assert.equal(result.isError, true, JSON.stringify(args));
  if (reason) assert.match(result.output[0].text, reason);
}

test("large HTML imports preserve the validated source, return short receipts and refresh the same draft", async () => {
  const { workspace, local, snapshot, write, edit } = await fixture("large");
  await fs.mkdir(local("outputs"));
  const file = "./outputs/模型 广场.htm";
  const source = "\uFEFF<!doctype html>\r\n<main>" + "按量计费 🚀".repeat(15000) + "</main>\r\n";
  await fs.writeFile(local(file), source);
  const args = { ...create, import_file: file };
  const created = await ok(write, args);
  assert.deepEqual(args, { ...create, import_file: file }, "the transcript must keep the path, not expand it to source");
  assert.equal(created.path, "../online/" + created.id + ".html");
  assert.equal(created.length, source.length);
  assert.equal(created.content_version, contentVersion(source));
  assert.ok(JSON.stringify(created).length < 1000);
  assert.equal(await snapshot(created), source);
  assert.equal((await ok(write, args)).id, created.id);

  const next = source.replace("按量计费", "余额充值");
  await fs.writeFile(local(file), next);
  await fails(write, args, /同名/);
  assert.equal(await snapshot(created), source);
  const updated = await ok(edit, { id: created.id, import_file: file, replace_all: true, base_version: created.content_version });
  await fs.unlink(local(file));
  assert.equal(updated.path, created.path);
  assert.equal(updated.content_version, contentVersion(next));
  assert.ok(JSON.stringify(updated).length < 1000);
  assert.equal(await snapshot(updated), next);
  assert.equal(workspace.deliveryFiles.length, 1);
  assert.equal(workspace.deliveryFiles[0].html, next);
  assert.deepEqual(workspace.deliveryChanges, []);
});

test("HTML imports respect existing versions even when another edit lands during the file read", async () => {
  const { workspace, local, snapshot, read, edit } = await fixture("revision");
  const before = await ok(read, { id: page.id });
  await fs.writeFile(local(replace.import_file), "<main>from local</main>");
  const readFile = workspace.readImportFile;
  workspace.readImportFile = async name => {
    const bytes = await readFile(name);
    await ok(edit, { id: page.id, old_text: "before", new_text: "newer" });
    return bytes;
  };
  await fails(edit, replace, /版本|base_version/);
  workspace.readImportFile = readFile;
  const current = await ok(read, { id: page.id });
  assert.equal(current.content, "<main>newer</main>");
  await fails(edit, replace, /版本|base_version/);
  assert.equal(await snapshot(before), current.content);
  const result = await ok(edit, { ...replace, base_version: current.content_version });
  assert.equal(result.path, before.path);
  assert.equal(await snapshot(result), "<main>from local</main>");
  assert.equal(workspace.deliveryChanges[0].base.html, page.html);
  assert.equal(workspace.deliveryChanges[0].html, "<main>from local</main>");
});

test("batch imports roll back all drafts and snapshots when a later file is invalid UTF-8", async () => {
  const { workspace, online, local, snapshot, write } = await fixture("batch");
  await fs.writeFile(local(create.import_file), "<main>模型</main>");
  const second = { ...create, title: "算力.html", import_file: "compute.html" };
  await fs.writeFile(local(second.import_file), Buffer.from([0x3c, 0x70, 0x3e, 0xc3, 0x28]));
  const list = [create, second, { title: "说明副本", parent_id: null, content: "<p>正文</p>" }];
  await fails(write, { list }, /第 2 项/);
  assert.deepEqual(workspace.entries, []);
  assert.deepEqual(await online.list(), []);
  await fs.writeFile(local(second.import_file), "<main>算力</main>");
  const receipts = await ok(write, { list });
  assert.deepEqual(await Promise.all(receipts.map(snapshot)), ["<main>模型</main>", "<main>算力</main>", "<p>正文</p>"]);
});

test("import_file cannot bypass type, version or mutually exclusive edit parameters", async () => {
  const { workspace, local, write, edit } = await fixture("invalid");
  await fs.writeFile(local(create.import_file), "<main>new</main>");
  for (const type of ["document", "canvas", "spreadsheet", "folder"]) await fails(write, { ...create, type });
  await fails(write, { ...create, content: "" });
  await fails(edit, { ...replace, id: doc.id, base_version: contentVersion(doc.html) });
  const { base_version, replace_all, ...target } = replace;
  await fails(edit, { ...target, base_version });
  await fails(edit, { ...target, replace_all });
  const patch = { old_text: "before", new_text: "newer" };
  for (const extra of [{ content: "" }, { append: true }, patch, { list: [patch] }, { format: "markdown" }])
    await fails(edit, { ...replace, ...extra });
  assert.deepEqual(workspace.entries, []);
  assert.deepEqual(workspace.changes, []);
});

test("the current editor accepts a local revision only after checking the online byte limit", async () => {
  let html = page.html;
  const { local, snapshot, read, edit } = await fixture("current", {
    read: () => ({ html }),
    write(value) { html = value; },
  });
  const before = await ok(read, { id: page.id });
  const file = local(replace.import_file);
  await fs.writeFile(file, "<main>" + "机".repeat(4_000_000) + "</main>");
  await fails(edit, replace, /12 MB/);
  assert.equal(html, page.html);
  assert.equal(await snapshot(before), page.html);
  const revision = (await snapshot(before)).replace("before", "after");
  await fs.writeFile(file, revision);
  const result = await ok(edit, replace);
  assert.equal(result.content_version, contentVersion(revision));
  assert.equal(html, revision);
  assert.equal(await snapshot(before), revision);
});

test("missing files, invalid content and aliases cannot escape the task or damage a previous snapshot", async () => {
  const { workspace, local, snapshot, write, read, edit } = await fixture("paths");
  const before = await ok(read, { id: page.id });
  await fs.writeFile(local("inside.html"), "<main>valid</main>");
  await fs.writeFile(local("../other.html"), "<main>outside</main>");
  await fs.symlink("../other.html", local("alias.html"));
  await fs.symlink("..", local("parent"));
  await fs.link(local("../other.html"), local("hardlink.html"));
  await fs.writeFile(local("wrong.csv"), "<main>wrong extension</main>");
  await fs.writeFile(local("binary.html"), "<main>\0</main>");
  await fs.writeFile(local("empty.html"), " \n");
  for (const import_file of ["missing.html", "../other.html", local("inside.html"), "alias.html", "parent/other.html",
    "hardlink.html", "sub/../inside.html", "wrong.csv", "binary.html", "empty.html"]) {
    await fails(write, { ...create, import_file });
    await fails(edit, { ...replace, import_file });
  }
  assert.deepEqual(workspace.entries, []);
  assert.deepEqual(workspace.changes, []);
  assert.equal(await snapshot(before), page.html);
});

test("imported scripts get the usual syntax diagnostics while embedded images retain their original bytes", async () => {
  const { local, snapshot, write, read, edit } = await fixture("warning");
  const source = '<img src="data:image/png;base64,AA==">\n<script>const price = ;</script>';
  await fs.writeFile(local(create.import_file), source);
  const created = await ok(write, create);
  assert.deepEqual(created.validation, { javascript: "failed", scripts_checked: 1 });
  assert.deepEqual((await ok(write, create)).validation, created.validation);
  assert.equal(created.syntax_warning.line, 2);
  const preview = await ok(read, { id: created.id });
  assert.match(preview.content, /xuye-image:/);
  assert.equal(created.content_version, contentVersion(preview.content));
  assert.equal(await snapshot(created), source);
  const updated = await ok(edit, replace);
  assert.deepEqual(updated.validation, created.validation);
  assert.equal(updated.syntax_warning.line, 2);
  const fixed = await ok(edit, { id: page.id, base_version: updated.content_version, old_text: "= ;", new_text: "= 2;" });
  assert.deepEqual(fixed.validation, { javascript: "passed", scripts_checked: 1 });
  assert.equal(fixed.syntax_warning, undefined);
  assert.equal(await snapshot(fixed), source.replace("= ;", "= 2;"));
});
