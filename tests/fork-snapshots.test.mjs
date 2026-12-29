import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createWorkbook } from "../shared/workbook.mjs";
import { replayWorkbookEdit } from "../shared/workbook-review.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-fork-"));
process.env.XUYE_DATA = root;
const { db } = await import("../server/storage.mjs");
const { createStage, taskEnvironment } = await import("../server/runtime/task-environment.mjs");
const { removeTranscript } = await import("../server/agent/queue.mjs");
const { contentVersion, onlineWorkspace } = await import("../server/workspace/online-files.mjs");
const { onlineSnapshots } = await import("../server/workspace/online-snapshots.mjs");
const { forkDrafts, forkSnapshots } = await import("../server/workspace/fork-snapshots.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
const { drawCanvasTool } = await import("../server/workspace/canvas-tools.mjs");
const { onlineTableTool } = await import("../server/agent/table-tool.mjs");
after(async () => {
  db.close();
  await fs.rm(root, {recursive:true, force:true});
});

const workbook = createWorkbook();
workbook.sheets[0].cells = {A1:{value:2}, B1:{value:3}};
const docs = [
  {id:"doc", type:"文档", title:"需求", html:"<p>原需求</p>"},
  {id:"page", type:"交互 HTML", title:"页面", html:"<h1>原页面</h1>"},
  {id:"book", type:"表格", title:"明细", workbook},
  {id:"board", type:"画布", title:"流程", scene:[]},
];
const identity = name => path.join(root, name + ".sqlite");
const cells = (base_version, ...cells) => ({
  id:"book", base_version, operations:[{op:"set_cells", sheet:"Sheet1", cells}],
});
async function session(id, files = docs, scope) {
  const stage = await createStage();
  const {env, online} = await taskEnvironment(stage, {}, {mountForShell(){}}, false, id);
  const {drafts, refs, selections} = await forkDrafts(id, files);
  const workspace = onlineWorkspace(files, "doc", null, {drafts});
  workspace.snapshots = onlineSnapshots(online, workspace, scope, selections);
  await workspace.snapshots.prepare("doc", [], refs);
  const tools = Object.fromEntries(onlineFileTools(workspace).map(tool => [tool.name, tool]));
  const call = tool => async args => {
    const result = await tool.execute(args);
    assert.equal(result.isError, false, result.output[0].text);
    return JSON.parse(result.output[0].text);
  };
  const file = receipt => path.resolve(env.cwd, receipt.path);
  return {
    stage, workspace, drafts,
    read: call(tools.read_online_doc), edit: call(tools.edit_online_doc),
    readHtml: call(tools.read_online_html), editHtml: call(tools.edit_online_html),
    readTable: call(tools.read_online_table), readCanvas: call(tools.read_online_canvas),
    table:call(onlineTableTool(workspace)), draw:call(drawCanvasTool(workspace)),
    record:entry => workspace.snapshots.record(id, entry),
    file, body:receipt => fs.readFile(file(receipt), "utf8"),
  };
}

test("forks pin four file drafts at the selected reply and can still fork the earlier question after deletion", async () => {
  const parent = identity("parent"), branch = identity("branch"), early = identity("early");
  const original = await session(parent);
  const doc = await original.read({id:"doc"});
  const page = await original.readHtml({id:"page"});
  const book = await original.readTable({id:"book"});
  const board = await original.readCanvas({id:"board"});
  await original.record(1);
  await original.edit({id:"doc", old_text:"原需求", new_text:"需求一"});
  await original.editHtml({id:"page", old_text:"原页面", new_text:"页面一"});
  const total = await original.table(cells(book.content_version, {cell:"C1", formula:"=A1+B1"}));
  await original.draw({id:"board", elements:[{id:"start", type:"rectangle", text:"提交", x:0, y:0, width:90, height:40}]});
  await original.record(2);

  await original.editHtml({id:"page", old_text:"页面一", new_text:"后续页面"});
  await original.table(cells(total.content_version, {cell:"C1", value:999}));
  await original.record(3);
  await forkSnapshots(parent, branch, new Map([[1,11],[2,12]]), 2);
  await removeTranscript(parent);
  await assert.rejects(fs.stat(original.stage), {code:"ENOENT"});

  const child = await session(branch);
  assert.equal(child.drafts.size, 4);
  assert.equal(await child.body(doc), "<p>需求一</p>");
  assert.equal(await child.body(page), "<h1>页面一</h1>");
  assert.equal(contentVersion(await child.body(book)), total.content_version);
  assert.equal(JSON.parse(await child.body(board)).elements[0].text, "提交");
  const inherited = await child.readTable({id:"book", sheet:"Sheet1", range:"C1"});
  assert.deepEqual(inherited.cells, [{address:"C1", content:"=A1+B1", value:5}]);
  assert.equal(inherited.path, book.path);
  assert.equal((await fs.stat(child.file(inherited))).mode & 0o222, 0);
  assert.deepEqual(child.workspace.deliveryChanges, []);

  const next = await child.table(cells(inherited.content_version, {cell:"D1", formula:"=C1*2"}));
  assert.equal(next.sample[0].value, 10);
  const [{workbookEdit}] = child.workspace.deliveryChanges;
  assert.equal(workbookEdit.baseVersion, book.content_version);
  assert.equal(contentVersion(JSON.stringify(replayWorkbookEdit(workbook, workbookEdit))), next.content_version);
  await child.draw({id:"board", elements:[
    {id:"done", type:"rectangle", text:"完成", x:180, y:0, width:90, height:40},
    {id:"link", type:"arrow", from:"start", to:"done"},
  ]});
  assert.deepEqual(JSON.parse(await child.body(board)).elements.map(e => e.id), ["start","done","link"]);
  await child.edit({id:"doc", old_text:"需求一", new_text:"分支需求"});
  assert.equal(child.workspace.deliveryChanges.find(item => item.id === "doc").base.html, docs[0].html);
  assert.equal(await child.body(doc), "<p>分支需求</p>");
  await forkSnapshots(branch, early, new Map([[11,21]]), 11);
  await removeTranscript(branch);
  const before = await session(early);
  assert.equal(before.drafts.size, 0);
  assert.equal(await before.body(doc), docs[0].html);
  assert.equal(await before.body(page), docs[1].html);
  assert.equal(await before.body(book), JSON.stringify(workbook));
  assert.deepEqual(JSON.parse(await before.body(board)).elements, []);
});

test("a fork cannot overwrite a newer saved version or restore a deleted file", async () => {
  const parent = identity("before-save"), branch = identity("after-save");
  const original = await session(parent);
  const doc = await original.edit({id:"doc", old_text:"原需求", new_text:"未采纳"});
  const page = await original.editHtml({id:"page", old_text:"原页面", new_text:"已删除"});
  await original.record(2);
  await forkSnapshots(parent, branch, new Map([[2,12]]), 2);
  const child = await session(branch, [{...docs[0], html:"<p>手工修改</p>"}]);
  assert.equal(child.drafts.size, 0);
  assert.equal(await child.body(doc), "<p>手工修改</p>");
  await assert.rejects(child.body(page), {code:"ENOENT"});
  assert.deepEqual(child.workspace.deliveryChanges, []);
});

test("restoring inherited edits to the saved version clears their draft, including after another fork", async () => {
  const parent = identity("edited"), branch = identity("reverted"), followup = identity("followup");
  const original = await session(parent);
  const page = await original.editHtml({id:"page", old_text:"原页面", new_text:"页面一"});
  const book = await original.readTable({id:"book"});
  const updated = await original.table(cells(book.content_version, {cell:"A1", value:6}));
  const board = await original.draw({id:"board", elements:[{id:"box", type:"rectangle", x:0, y:0, width:40, height:40}]});
  await original.record(2);
  await forkSnapshots(parent, branch, new Map([[2,12]]), 2);
  const child = await session(branch);
  const remove = {id:"board", remove:["box"]};
  const failed = await drawCanvasTool(child.workspace).execute({list:[remove, {id:"missing", remove:["other"]}]});
  assert.ok(failed.isError);
  assert.equal(JSON.parse(await child.body(board)).elements[0].id, "box");
  await child.draw({list:[remove]});
  await child.editHtml({id:"page", old_text:"页面一", new_text:"原页面"});
  const restored = await child.table(cells(updated.content_version, {cell:"A1", value:2}));
  assert.equal(restored.content_version, book.content_version);
  assert.equal(await child.body(book), JSON.stringify(workbook));
  assert.equal(await child.body(page), docs[1].html);
  assert.deepEqual(JSON.parse(await child.body(board)).elements, []);
  assert.deepEqual(child.workspace.deliveryChanges, []);
  await child.record(13);
  const reopened = await session(branch);
  assert.equal(reopened.drafts.size, 0);
  assert.equal(await reopened.body(page), docs[1].html);
  assert.equal(await reopened.body(book), JSON.stringify(workbook));
  await forkSnapshots(branch, followup, new Map([[12,22],[13,23]]), 13);
  const next = await session(followup);
  assert.equal(next.drafts.size, 0);
  assert.equal(await next.body(page), docs[1].html);
  assert.equal(await original.body(page), "<h1>页面一</h1>");
});

test("a fork restores paths from different turns without mounting later files", async () => {
  const parent = identity("multiple"), child = identity("earlier");
  const first = await session(parent);
  const page = await first.editHtml({id:"page", old_text:"原页面", new_text:"第一轮"});
  await first.record(2);
  const second = await session(parent);
  const doc = await second.edit({id:"doc", old_text:"原需求", new_text:"第二轮"});
  await second.record(4);
  const last = await session(parent);
  const book = await last.readTable({id:"book"});
  await last.record(6);
  await forkSnapshots(parent, child, new Map([[2,12],[4,14],[6,16]]), 4);
  await removeTranscript(parent);
  const branch = await session(child);
  for (const file of [page, doc]) {
    assert.equal(contentVersion(await branch.body(file)), file.content_version);
    const version = await (file === doc ? branch.read : branch.readHtml)({id:file.id});
    assert.equal(version.path, file.path);
    assert.equal(version.content_version, file.content_version);
  }
  await assert.rejects(branch.body(book), {code:"ENOENT"});
  await branch.editHtml({id:"page", base_version:page.content_version, old_text:"第一轮", new_text:"第二版"});
  assert.equal(await branch.body(page), "<h1>第二版</h1>");
  await removeTranscript(child);
  await assert.rejects(branch.body(page), {code:"ENOENT"});
});

test("a selection path stays a fragment after a fork and expires on a new revision", async () => {
  const parent = identity("selection"), child = identity("selection-child");
  const scope = {fileId:"doc", read:html => html.slice(3, -4)};
  const original = await session(parent, docs, scope);
  const item = await original.edit({id:"doc",old_text:"原需求",new_text:"新需求"});
  assert.equal(item.path,"../online/doc.selection.html");
  assert.equal(await original.body(item),"新需求");
  await original.record(2);
  await forkSnapshots(parent, child, new Map([[2,12]]), 2);
  await removeTranscript(parent);
  const branch = await session(child);
  assert.equal(await branch.body(item),"新需求");
  const full = await branch.read({id:"doc"});
  assert.equal(full.content_version, item.content_version);
  assert.equal(await branch.body(full),"<p>新需求</p>");
  await branch.edit({id:"doc",old_text:"新需求",new_text:"修改"});
  await assert.rejects(branch.body(item), {code:"ENOENT"});
});
