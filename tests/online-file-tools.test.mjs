import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { MAX_VIDEO_BYTES } from "../shared/document-video.mjs";
import { tmpdir } from "node:os";
import path from "node:path";

const directory = await mkdtemp(path.join(tmpdir(), "papersail-file-tools-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { onlineWorkspace, contentVersion } = await import("../server/workspace/online-files.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
const { createAgentTools } = await import("../server/agent/tools.mjs");
const { cellSelectionScope } = await import("../server/agent/cell-selection.mjs");
const { onlineImages } = await import("../server/workspace/online-images.mjs");
const { resourceDirectory, uploadVideo } = await import("../server/attachments/resources.mjs");
const { readTaskImport } = await import("../server/runtime/file-tools.mjs");
const { agentHistory, transcriptPath } = await import("../server/agent/history.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

function tools(nodes, scope) {
  const workspace = onlineWorkspace(nodes, nodes[0].id);
  const byName = Object.fromEntries(onlineFileTools(workspace, scope).map(tool => [tool.name, tool]));
  return { workspace, ...byName };
}

async function call(tool, args) {
  const result = await tool.execute(args);
  const text = result.output[0].text;
  assert.equal(result.isError, false, text.slice(0, 250));
  assert.ok(Buffer.byteLength(text) <= (tool.outputLimits?.maxBytes ?? Infinity));
  return JSON.parse(text);
}

const title = "算力服务器管理-原型.html";
const html = { parent_id: null, title, content: "<main>v1</main>" };

test("inline script syntax warnings preserve the HTML draft and support a targeted repair", async () => {
  const { write_online_html:write, edit_online_html:edit, workspace } = tools([{ id: "doc", type: "文档", title: "PRD" }]);
  const content = [
    "<main>租期</main>", "<script", ' type="text/javascript">', "const host = 1;",
    "const status = '租用中;", "</script>",
  ].join("\r\n");
  const created = await call(write, { ...html, content });
  assert.equal(workspace.target(created.id).html, content);
  assert.equal(created.content_version, contentVersion(content));
  assert.deepEqual(created.validation, { javascript: "failed", scripts_checked: 1 });
  assert.equal(created.syntax_warning.line, 5);
  assert.ok(created.syntax_warning.message);
  assert.ok(created.syntax_warning.snippet.includes("租用中"));
  const bad = await call(edit, {id:created.id, base_version:created.content_version,
    old_text:"'租用中;", new_text:"'已到期;"});
  assert.equal(bad.syntax_warning.line, 5);
  assert.ok(bad.syntax_warning.snippet.includes("已到期"));
  const repaired = await call(edit, {id:created.id, base_version:bad.content_version,
    old_text:"'已到期;", new_text:"'已到期';"});
  assert.deepEqual(repaired.validation, { javascript: "passed", scripts_checked: 1 });
  assert.equal(repaired.syntax_warning, undefined);
  assert.equal(workspace.target(created.id).html, content.replace("租用中", "已到期'"));
});

test("HTML diagnostics ignore inert scripts and never execute valid code", async () => {
  const { write_online_html:write, write_online_doc:writeDoc } = tools([{ id: "doc", type: "文档", title: "PRD" }]);
  const content = [
    "<!-- <script>const bad = ;</script> -->",
    "<template><script>const bad = ;</script></template>",
    '<script src="extra.js">const bad = ;</script>',
    '<script type="application/json">{"n":1}</script>',
    '<script type="module">export const name = 1;</script>',
    '<script>globalThis.paperSailScriptRan = true; throw new Error("runtime");</script>',
  ].join("\n");
  const page = await call(write, { ...html, content });
  assert.deepEqual(page.validation, { javascript: "partial", scripts_checked: 1, reason: "external_or_module" });
  assert.equal(page.syntax_warning, undefined);
  assert.equal(globalThis.paperSailScriptRan, undefined);
  const rich = await call(writeDoc, { ...html, content:"<script>const bad=;</script>" });
  assert.equal(rich.validation, undefined);
  assert.equal(rich.syntax_warning, undefined);
});

test("HTML receipts distinguish full checks, skipped scripts, and bounded checks", async () => {
  const { write_online_html:write } = tools([{ id: "doc", type: "文档", title: "PRD" }]);
  const script = "<script>void 0;</script>";
  const cases = [
    ["<p>Static</p>", "skipped", 0, "no_inline_script"],
    ['<script type="module">export default 1</script>', "skipped", 0, "external_or_module"],
    ['<script src="app.js"></script>', "skipped", 0, "external_or_module"],
    [script + "<script>const x =", "partial", 1, "unclosed_script"],
    [script + "a".repeat(1_000_000), "skipped", 0, "size_limit"],
    [script.repeat(65), "partial", 64, "script_limit"],
    [script.repeat(64), "passed", 64],
    [script + '<script type="application/json">{}</script>', "passed", 1],
  ];
  for (const [i, [content, javascript, scripts_checked, reason]] of cases.entries()) {
    const result = await call(write, { ...html, title: i + ".html", content });
    assert.deepEqual(result.validation, { javascript, scripts_checked, ...(reason && { reason }) });
    assert.equal(result.syntax_warning, undefined);
  }
});

test("an HTML receipt reports one compact warning even with long minified scripts", async () => {
  const { write_online_html:write } = tools([{ id:"doc", type:"文档", title:"PRD" }]);
  const code = "0;".repeat(30000) + "const price = ;";
  const content = "<script>" + code + "</script>\n<script>const units = ;</script>";
  const page = await call(write, { ...html, content });
  assert.equal(page.syntax_warning.line, 1);
  assert.ok(page.syntax_warning.snippet.includes("price"));
  assert.ok(JSON.stringify(page.syntax_warning).length < 512);
});

test("names are scoped to immediate parent and canonical type, including pending files", async () => {
  const { workspace, write_online_html:write, read_online_html:read, edit_online_html:edit, write_online_doc:writeDoc } = tools([
    { id: "original", type: "HTML", title, html: "previous" },
    { id: "folder", type: "文件夹", title },
  ]);
  const { id } = await call(writeDoc, html);
  const child = await call(write, { ...html, parent_id: "folder" });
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
  const { workspace, edit_online_html:edit, edit_online_doc:editDoc, write_online_html:write } = tools([
    { id: "doc", title, type: "需求文档" },
    { id: "parent", title: "父级", type: "文件夹" },
    { id: "page", title: "草稿", type: "交互 HTML", parent: "parent" },
    { id: "memo", title, type: "备忘录", parent: "parent" },
  ]);
  assert.equal((await edit.execute({ id: "page", title, parent_id: null })).isError, false);
  const duplicate = await editDoc.execute({ id: "memo", parent_id: null });
  assert.ok(duplicate.isError);
  assert.match(duplicate.output[0].text, /同名/);
  assert.equal(workspace.target("memo").parent, "parent");
  const batch = await write.execute({ list: [{ ...html, title: "新页面" }, html] });
  assert.ok(batch.isError);
  assert.match(batch.output[0].text, /第 2 项.*同名/);
  assert.equal(workspace.entries.length, 0);
});

test("typed metadata edits move and rename files and folders without allowing changes to other types", async () => {
  const workspace = onlineWorkspace([{id:"root",title:"Root",type:"文档"}], "root");
  const tools = agentTools(workspace);
  const folder = await call(tools.write_online_folder, {parent_id:null, title:"Drafts"});
  assert.equal(folder.type, "folder");
  const rename = await tools.edit_online_folder.execute({id:folder.id,title:"Review",parent_id:"root"});
  assert.equal(rename.isError, false, rename.output[0].text);
  assert.equal(workspace.target(folder.id).title, "Review");
  assert.equal(workspace.target(folder.id).parent, "root");
  const files = {doc:{content:"<p>Text</p>"}, html:{content:"<main>Page</main>"}, table:{}, canvas:{elements:[]}};
  for (const [kind, args] of Object.entries(files)) {
    const {id} = await call(tools["write_online_" + kind], {parent_id:null, title:kind, ...args});
    const edit = tools["edit_online_" + kind];
    assert.ok((await edit.execute({id:folder.id,title:"Invalid"})).isError);
    assert.ok((await tools.edit_online_folder.execute({id,title:"Invalid"})).isError);
    const moved = await edit.execute({id, title:kind + " draft", parent_id:folder.id});
    assert.equal(moved.isError, false, moved.output[0].text);
    assert.equal(workspace.target(id).title, kind + " draft");
    assert.equal(workspace.target(id).parent, folder.id);
  }
  assert.equal(workspace.target(folder.id).title, "Review");
  const listing = await call(tools.list_online_files, {parent_id:folder.id});
  assert.deepEqual(listing.files.map(file => file.title).sort(), Object.keys(files).map(k => k + " draft").sort());
  assert.ok((await tools.edit_online_folder.execute({id:folder.id,parent_id:listing.files[0].id})).isError);
  assert.equal(workspace.target(folder.id).parent, "root");
});

test("unpaged HTML and document reads return complete JSON, preserving explicit pages, search and batches", async () => {
  const source = "<html>" + "字".repeat(65442 - 13) + "</html>";
  const doc = "<p>" + "中文段落".repeat(25000) + "</p>";
  const { read_online_html:read, read_online_doc:readDoc, grep_online_html:grep, workspace } = tools([
    { id: "page", title, type: "交互 HTML", html: source },
    { id: "page2", title: "Copy", type: "交互 HTML", html: source },
    { id: "doc", title, type: "文档", html: doc },
  ]);
  const whole = await call(read, { id: "page" });
  assert.equal(whole.content.length, 65442);
  assert.equal(whole.content, source);
  assert.equal(whole.content_version, contentVersion(source));
  assert.equal(whole.next_offset, null);
  const batch = await call(read, { list: [{ id: "page" }, { id: "page2" }] });
  assert.deepEqual(batch.map(r => r.content), [source, source]);
  assert.ok((await read.execute({ list: [{ id: "page" }, { id: "doc" }] })).isError);
  const document = await call(readDoc, { id: "doc" });
  assert.equal(document.content, doc);
  const status = await workspace.saveDocumentHtml("doc", document.content_version, "<p>new</p>");
  assert.equal(typeof status, "string");
  const page = await call(read, { id: "page", offset: 31200, limit: 3000 });
  assert.equal(page.content, source.slice(31200, 34200));
  assert.equal(page.next_offset, 34200);
  assert.equal((await call(read, { id: "page", limit: 6 })).content, "<html>");
  assert.equal((await call(read, { id: "page", offset: 65435 })).content, "</html>");
  assert.ok((await read.execute({ id: "page", search: "</html>" })).isError);
  assert.equal((await call(grep, { id: "page", patterns: ["</html>"] })).results[0].matches[0].offset, 65435);
});

test("source reads honor only caller pagination, including large multi-byte batches and selections", async () => {
  const source = "长文本".repeat(300000) + "end";
  const fragment = source.slice(500000);
  const { read_online_doc:read } = tools([{ id: "large", type: "文档", html: source }], {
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
  const { read_online_doc:readDoc, read_online_table:readTable } = tools([
    { id: "doc", type: "文档", html: "<table><tr><td>" + value + "</td></tr></table>" },
    { id: "book", type: "表格", workbook: { sheets: [sheet] } },
  ]);
  const doc = await call(readDoc, { id: "doc", table: "T1", range: "A1" });
  const book = await call(readTable, { id: "book", sheet: "s", range: "A1:B1" });
  assert.equal(doc.cells[0].content, value);
  assert.deepEqual(book.cells.map(c => c.content), [value, value]);
});

test("table tools cannot read or update document tables, and document tools reject workbooks", async () => {
  const doc = { id:"doc", type:"文档", html:"<table><tr><td>100</td></tr></table>" };
  const book = { id:"book", type:"表格", workbook:{sheets:[{id:"s",name:"Sheet1",cells:{A1:{value:50}}}]} };
  const workspace = onlineWorkspace([doc, book], doc.id);
  const t = agentTools(workspace);
  for (const [wrong, id] of [["table",doc.id], ["doc",book.id]]) {
    const base_version = workspace.read({id}).content_version;
    const destination = wrong === "doc" ? {table:"T1"} : {sheet:"s"};
    const operations = [{op:"set_cells", ...destination, cells:[{cell:"A1",value:0}]}];
    for (const [verb, args] of [["read",{}],["grep",{patterns:["0"]}],["edit",{base_version,operations}]]) {
      const result = await t[verb + "_online_" + wrong].execute({id,...args});
      assert.equal(result.isError, true, result.output[0].text);
    }
    assert.equal(workspace.read({id}).content_version, base_version);
  }
  assert.deepEqual(workspace.changes, []);
});

function agentTools(workspace, scope) {
  const tools = createAgentTools({workspace, scope, env:{cwd:directory}, network:{},
    imageTool:{name:"read_online_image"}, compactTool:{name:"compact_context"}});
  const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
  assert.equal(Object.keys(byName).length, tools.length);
  return byName;
}

test("typed file tools retain compact declarations, native spreadsheet formulas and editable canvas elements", async () => {
  const workspace = onlineWorkspace([{id:"doc",type:"文档",title:"Notes"}],"doc");
  const tools = agentTools(workspace);
  for (const kind of ["canvas", "doc", "table", "html"])
    for (const verb of ["read", "grep", "write", "edit"]) assert.ok(tools[verb + "_online_" + kind]);
  for (const verb of ["read", "grep", "write", "edit"]) assert.equal(tools[verb + "_online_file"], undefined);
  assert.equal(tools.draw_online_canvas, undefined);
  assert.equal(tools.write_online_folder.parameters.properties.operations, undefined);
  assert.ok(tools.edit_online_folder);
  assert.ok(tools.list_online_files);
  const operations = tools.edit_online_table.parameters.properties.operations;
  assert.ok(operations.items.properties.op.enum.includes("add_sheet"));
  assert.ok(!operations.items.properties.op.enum.includes("create_table"));
  assert.ok(JSON.stringify(operations).length < 1000);
  const book = await call(tools.write_online_table, {parent_id:null, title:"Revenue",
    operations:[{op:"set_cells",sheet:"Sheet1",cells:[{cell:"B2", value:106}]}]});
  const version = {id:book.id, base_version:book.content_version};
  const invalid = await tools.edit_online_table.execute({...version,
    operations:[{op:"set_cells", sheet:"Sheet1", cells:[{cell:"C2", value:0, accidental:true}]}]});
  assert.equal(invalid.isError,true);
  const saved = await call(tools.edit_online_table, {...version, operations:[
    {op:"fill_range", sheet:"Sheet1",range:"C2:C2",formula:"=B2/1.06"}]});
  assert.equal(saved.sample[0].value,100);
  const canvas = await call(tools.write_online_canvas, {parent_id:null,title:"Flow",
    elements:[{id:"start",type:"rectangle",text:"Start"}]});
  const changed = await tools.edit_online_canvas.execute({id:canvas.id,elements:[
    {id:"end",type:"ellipse",text:"End"}, {id:"link",type:"arrow",from:"start",to:"end"}]});
  assert.equal(changed.isError,false,changed.output[0].text);
  assert.equal(workspace.target(canvas.id).drawing.elements.length,3);
  assert.equal((await tools.edit_online_doc.execute({id:canvas.id, append:true, content:"Text"})).isError,true);
});

test("completed draw_online_canvas calls replay from history without exposing another canvas tool", async () => {
  const file = transcriptPath("canvas", "archive");
  await mkdir(path.dirname(file), {recursive:true});
  const log = new DatabaseSync(file);
  const input = {id:"canvas",elements:[{id:"one",type:"rectangle",text:"Step"}]};
  try {
    log.exec(`CREATE TABLE conversations(id,owner_conversation_id,owner_task_id);
      INSERT INTO conversations VALUES(1,NULL,NULL);
      CREATE TABLE entries(id INTEGER PRIMARY KEY,conversation_id,record);
      CREATE TABLE submissions(id,conversation_id,record);`);
    const append = log.prepare("INSERT INTO entries(conversation_id,record) VALUES(1,?)");
    const write = (kind, message) => append.run(JSON.stringify({kind,model:[message]}));
    write("pi.user", {content:[{text:"\nReferences: []\nUser: Draw"}]});
    write("pi.assistant", {content:[{type:"toolCall",id:"c",name:"draw_online_canvas",arguments:input}]});
    write("pi.tool-result", {toolCallId:"c",content:[{type:"text",text:"saved"}]});
  } finally { log.close(); }
  const [call] = agentHistory("canvas","archive").turns[0].toolCalls;
  assert.equal(call.name,"draw_online_canvas");
  assert.equal(call.status,"done");
  assert.deepEqual(agentHistory("canvas","archive",call.key), {input,status:"done",result:["saved"]});
});

test("document tools insert native images, videos and tables, retaining version and rollback checks", async () => {
  const images = onlineImages();
  const src = "data:image/png;base64,AA==";
  const image_id = images.projectHtml('<img src="' + src + '">').split('"')[1];
  const req = Readable.from([Buffer.from("1a45dfa3874282847765626d18538067", "hex")]);
  req.headers = {"content-type":"video/webm"};
  const {id:video_id} = await uploadVideo(req);
  const workspace = onlineWorkspace([{id:"main",type:"交互 HTML",title:"Page"}],"main",undefined,{images});
  const tools = agentTools(workspace);
  const created = await call(tools.write_online_doc, {title:"PRD",parent_id:null,format:"markdown",content:"# Checkout",
    operations:[{op:"insert_image",image_id,alt:'a"b',anchor:"B1",side:"after"},
      {op:"create_table",headers:["Price","Total"],rows:[["4",""]]}]});
  const {id,content_version:base_version} = created;
  assert.equal(created.results[1].table,"T1");
  const before = workspace.source({id}).html;
  assert.ok(before.includes(src));
  assert.match(before,/alt="a&quot;b"/);
  const cell = {op:"set_cells",table:"T1",cells:[{cell:"B2",formula:"=A2*3"}]};
  for (const bad of ["https://example.com/clip.mp4","../video","0".repeat(64)]) {
    const failed = await tools.edit_online_doc.execute({id,base_version,operations:[cell,{op:"insert_video",video_id:bad}]});
    assert.equal(failed.isError,true);
    assert.equal(workspace.source({id}).html,before);
  }
  const edited = await call(tools.edit_online_doc, {id,base_version,operations:[
    cell,{op:"insert_video",video_id,anchor:"T1",side:"before"}]});
  const body = workspace.source({id}).html;
  assert.ok(body.indexOf('data-video-id="' + video_id + '"') > body.indexOf("<img"));
  assert.match(body,/<\/video><table>/);
  assert.match(body,/data-formula="=A2\*3"/);
  assert.equal((await tools.edit_online_doc.execute({id,base_version,operations:[cell]})).isError,true);
  await call(tools.edit_online_doc, {id,base_version:edited.content_version,append:true,content:"<p>Done</p>"});
  assert.ok(workspace.target(id).html.endsWith("<p>Done</p>"));
});

test("document cell selections expose only bounded edit_online_doc operations", async () => {
  const doc = {id:"doc",type:"文档",html:"<table><tr><td>A</td><td>B</td></tr></table>"};
  const workspace = onlineWorkspace([doc],doc.id);
  const scope = cellSelectionScope({id:doc.id,tableIndex:0,cells:[{address:"A1",row:0,column:0,sample:"A"}]},doc.html);
  const tools = agentTools(workspace,scope);
  assert.deepEqual(Object.keys(tools).filter(name=>/^(write|edit)_online/.test(name)),["edit_online_doc"]);
  const version = {id:doc.id, base_version:contentVersion(doc.html)};
  for (const args of [{append:true,content:"outside"},{operations:[{op:"insert_video",video_id:"4".repeat(64)}]},
    {operations:[{op:"set_cells",table:"T1",cells:[{cell:"B1",value:"outside"}]}]}]) {
    const result = await tools.edit_online_doc.execute({...version,...args});
    assert.equal(result.isError,true);
    assert.equal(workspace.target(doc.id).html,doc.html);
  }
  await call(tools.edit_online_doc, {...version,operations:[{op:"set_cells",table:"T1",cells:[{cell:"A1",value:"inside"}]}]});
  assert.match(workspace.target(doc.id).html,/inside/);
});

test("task media imports validate snapshots, file signatures, selection bounds and transactional cleanup", async () => {
  const work = await mkdtemp(path.join(directory, "media-"));
  const images = onlineImages();
  const doc = {id:"doc",type:"文档",html:"<table><tr><td>A</td><td>B</td></tr></table>"};
  const workspace = onlineWorkspace([doc], doc.id, undefined, {
    images, readImportFile:(name, opts) => readTaskImport(work, path.join(directory,"inputs"), {}, name, opts),
  });
  const tools = agentTools(workspace);
  const bytes = Buffer.from("1a45dfa3874282847765626d18538067", "hex");
  const logo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  await mkdir(path.join(work,"output"));
  await writeFile(path.join(work,"output/clip.webm"), bytes);
  await writeFile(path.join(work,"output/logo.png"), logo);
  await writeFile(path.join(work,"invalid.mp4"), logo);
  await writeFile(path.join(work,"huge.webm"), bytes);
  await truncate(path.join(work,"huge.webm"), MAX_VIDEO_BYTES + 1);
  await symlink(path.join(work,"output/clip.webm"), path.join(work,"link.webm"));
  const image = {op:"insert_image", path:"output/logo.png"};
  const video = {op:"insert_video", path:"output/clip.webm"};
  const request = {title:"DEMO",parent_id:null,content:"<p>Demo</p>", operations:[image,video]};
  const {id} = await call(tools.write_online_doc, request);
  const source = workspace.source({id}).html;
  assert.ok(source.includes("data:image/png;base64," + logo.toString("base64")));
  assert.match(workspace.target(id).html, /<img src="xuye-image:[0-9a-f]{64}"/);
  const videoId = /<video data-video-id="([0-9a-f]{64})"/.exec(source)[1];
  assert.deepEqual(await readFile(path.join(resourceDirectory, videoId)), bytes);
  const otherId = "f".repeat(64);
  await writeFile(path.join(resourceDirectory,otherId),logo);
  const before = await readdir(resourceDirectory);
  for (const op of [
    {...video,path:"https://example.com/clip.webm"}, {...video,path:"../clip.webm"},
    {...video,path:path.join(work,"output/clip.webm")}, {...video,path:"link.webm"},
    {...video,path:"huge.webm"}, {...video,path:"invalid.mp4"}, {...video,video_id:videoId},
    {op:"insert_video",video_id:otherId}, {...image,path:video.path},
    {...video,anchor:"B999",side:"before"},
  ]) {
    const invalid = await tools.write_online_doc.execute({...request, title:"Invalid", operations:[op]});
    assert.equal(invalid.isError,true, JSON.stringify(op));
  }
  const failed = await tools.write_online_doc.execute({list:[{...request,title:"New"}, request]});
  assert.equal(failed.isError,true);
  assert.deepEqual(await readdir(resourceDirectory),before);
  assert.equal(workspace.entries.length,1);
  const scope = cellSelectionScope({id:doc.id,tableIndex:0,cells:[{address:"A1",row:0,column:0,sample:"A"}]},doc.html);
  const editor = agentTools(workspace,scope).edit_online_doc;
  const version = {id:doc.id,base_version:contentVersion(doc.html)};
  assert.equal((await editor.execute({...version,operations:[{...image,table:"T1",cell:"B1"}]})).isError,true);
  await call(editor,{...version,operations:[{...image,table:"T1",cell:"A1"}]});
  assert.match(workspace.source({id:doc.id}).html,/<td>A<img src="data:image\/png;base64,[^"]+"><\/td><td>B<\/td>/);
});
