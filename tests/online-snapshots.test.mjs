import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWorkbook } from "../shared/workbook.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-snapshot-"));
process.env.XUYE_DATA = root;
const { db } = await import("../server/storage.mjs");
const { taskEnvironment, createStage } = await import("../server/runtime/task-environment.mjs");
const { onlineWorkspace, contentVersion } = await import("../server/workspace/online-files.mjs");
const { onlineSnapshots } = await import("../server/workspace/online-snapshots.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
const { onlineImages } = await import("../server/workspace/online-images.mjs");
const { sharedDrafts } = await import("../server/agent/shared-drafts.mjs");
const { drawCanvasTool } = await import("../server/workspace/canvas-tools.mjs");
const { onlineTableTool } = await import("../server/agent/table-tool.mjs");
const { selectionScope } = await import("../server/agent/selection.mjs");
const { selectionEditTool } = await import("../server/agent/selection-tool.mjs");
after(async () => {
  db.close();
  await fs.rm(root, {recursive:true, force:true});
});

const page = {id:"page", title:"原型", type:"交互 HTML", html:"<p>before</p>"};
const doc = {id:"doc", title:"正文", type:"文档", html:'<p>保留</p><img src="data:image/png;base64,AA==">',
  outputs:[{ version:3, html:"<p>old</p>" }]};
async function start(identity, scope) {
  const stage = await createStage();
  const {online, env, readImportFile} = await taskEnvironment(stage, {}, {mountForShell(){}}, false, identity);
  const nodes = [page, doc, {id:"book", type:"表格", title:"工作簿", workbook:createWorkbook()}];
  const workspace = onlineWorkspace(nodes, page.id, null, {images:onlineImages(), readImportFile});
  workspace.snapshots = onlineSnapshots(online, workspace, scope);
  const tools = Object.fromEntries(onlineFileTools(workspace, scope).map(tool => [tool.name, tool]));
  async function contents({path:file}) {
    assert.equal(path.dirname(file), "../online");
    return fs.readFile(path.resolve(env.cwd, file), "utf8");
  }
  return {workspace, online, tools, cwd:env.cwd, table:onlineTableTool(workspace), contents};
}
async function ok(tool, args) {
  const result = await tool.execute(args);
  assert.equal(result.isError, false, result.output[0].text);
  return JSON.parse(result.output[0].text);
}

test("listing never mounts files, while references, historical reads and edits expose the correct revisions", async () => {
  const {online,workspace,tools,contents} = await start("refs");
  const files = await ok(tools.list_online_files,{parent_id:null});
  assert.equal(files.files.length,3);
  assert.ok(files.files.every(file => !file.path));
  assert.deepEqual(await online.list(),[]);
  const refs = [{read_online_doc:{id:"doc"}},{read_online_html:{id:"doc",version:3,file:"html"}}];
  const current = await workspace.snapshots.prepare("page",refs);
  assert.equal(await contents(current),page.html);
  assert.equal(await contents(refs[0]),doc.html);
  assert.equal(await contents(refs[1]),"<p>old</p>");
  const body = await ok(tools.read_online_doc,{id:"doc"});
  const source = await ok(tools.read_online_html,{id:"page"});
  assert.equal(body.path,refs[0].path);
  assert.equal(source.path,current.path);
  assert.ok(body.content.includes("xuye-image:"));
  assert.equal(contentVersion(body.content),refs[0].content_version);
  assert.equal(source.content_version,contentVersion(page.html));
  const change = await ok(tools.edit_online_html,{id:"page",base_version:current.content_version,old_text:"before",new_text:"after"});
  assert.equal(change.path,current.path);
  assert.equal(change.content_version,contentVersion("<p>after</p>"));
  assert.equal(await contents(current),"<p>after</p>");
  assert.equal(page.html,"<p>before</p>");
  const later = await start("refs");
  const latest = await later.workspace.snapshots.prepare("page",[],workspace.snapshots.references());
  assert.equal(latest.path,current.path);
  assert.equal(await later.contents(latest),page.html);
  assert.equal(await contents(current),"<p>after</p>");
  const historical = await ok(later.tools.read_online_html,refs[1].read_online_html);
  assert.equal(historical.path,refs[1].path);
  assert.equal(await later.contents(historical),"<p>old</p>");
});

test("failed batches never reach the task view, successful creates and drawing edits refresh it", async () => {
  const {online,workspace,tools,contents} = await start("batch");
  const canvas = {title:"流程",parent_id:null,elements:[]};
  const failure = await tools.write_online_canvas.execute({list:[canvas,{title:"bad",elements:[],parent_id:"missing"}]});
  assert.ok(failure.isError);
  assert.match(failure.output[0].text,/第 2 项/);
  assert.deepEqual(await online.list(),[]);
  const [board,second] = await ok(tools.write_online_canvas,{list:[canvas,{...canvas,title:"另一个流程"}]});
  assert.deepEqual(JSON.parse(await contents(second)),{elements:[]});
  const created = await ok(tools.write_online_doc,{title:"文档",content:"<p>OK</p>",parent_id:null});
  assert.equal(await contents(created),"<p>OK</p>");
  const draw = drawCanvasTool(workspace);
  const drawn = await ok(draw,{id:board.id,elements:[{id:"box",type:"rectangle",x:0,y:0,width:90,height:80,text:"输入"}]});
  assert.equal(drawn.path,board.path);
  assert.equal(JSON.parse(await contents(board)).elements[0].id,"box");
  await ok(draw,{id:board.id,remove:["box"]});
  assert.deepEqual(JSON.parse(await contents(board)).elements,[]);
});

test("one write imports a generated CSV and fills formulas, publishing only a valid workbook", async () => {
  const {workspace,online,cwd,contents,tools} = await start("csv-create");
  const {write_online_table:write, read_online_table:read} = tools;
  const file = "report.csv", sheet = "Sheet1";
  await fs.writeFile(path.join(cwd,file), '\uFEFF渠道,收入,订单数,客单价\r\n"API,国内",120,3,\r\n海外,0,0,\r\n直销,129,2,\r\n');
  const create = formula => ({
    title:"渠道汇总", parent_id:null,
    operations:[
      {op:"import_file", path:file, sheet},
      {op:"fill_range", sheet, range:"D2:D4", formula},
    ],
  });
  const failure = await write.execute(create("=B2/C2"));
  assert.equal(failure.isError,true);
  assert.match(failure.output[0].text,/D3 #DIV\/0!/);
  assert.deepEqual(workspace.entries,[]);
  assert.deepEqual(await online.list(),[]);

  const result = await ok(write,create("=IF(C2=0,0,B2/C2)"));
  assert.equal(result.calculation,undefined);
  assert.deepEqual(result.sample,[
    {address:"D2",content:"=IF(C2=0,0,B2/C2)",value:40},
    {address:"D4",content:"=IF(C4=0,0,B4/C4)",value:64.5},
  ]);
  const snapshot = await contents(result);
  assert.equal(result.content_version,contentVersion(snapshot));
  assert.equal(JSON.parse(snapshot).sheets[0].cells.A2.value,"API,国内");
  const row = await ok(read,{id:result.id,sheet,range:"D3"});
  assert.deepEqual(row.cells,[{address:"D3",content:"=IF(C3=0,0,B3/C3)",value:0}]);
});

test("the same generated CSV feeds a workbook and a document, with no partial update on error", async () => {
  const {workspace,cwd,contents,table,tools} = await start("csv");
  const refs = [{read_online_doc:{id:"doc"}}];
  const book = await workspace.snapshots.prepare("book",refs);
  const before = await contents(book);
  await fs.writeFile(path.join(cwd,"data.csv"),"渠道,收入\nAPI,180\n线上,120");
  const source = {op:"import_file", path:"data.csv"};
  const args = {id:"book",base_version:book.content_version,operations:[{...source,sheet:"Sheet1"}]};
  const failure = await table.execute({...args,operations:[...args.operations,{...source,sheet:"missing"}]});
  assert.ok(failure.isError);
  assert.equal(await contents(book),before);
  const change = await ok(table,args);
  assert.equal(change.path,book.path);
  assert.equal(change.content_version,contentVersion(await contents(book)));
  assert.equal(JSON.parse(await contents(book)).sheets[0].cells.B2.value,180);
  const edit = await ok(tools.edit_online_doc,{id:"doc",base_version:refs[0].content_version,operations:[{...source,table:"new"}]});
  const rows = workspace.read({id:"doc",table:edit.results[0].table,range:"B2:B3"});
  assert.deepEqual(rows.cells.map(c=>c.content),[180,120]);
  assert.equal(edit.path,refs[0].path);
  assert.match(await contents(edit),/data:image\/png;base64,AA==[\s\S]*<table[\s\S]*线上/);
  assert.equal(edit.content_version,workspace.read({id:"doc"}).content_version);
});

test("a selection never mounts the containing HTML and projection failures do not repeat committed edits", async () => {
  const scope = selectionScope([{kind:"range",id:"page",start:3,end:9,text:"before",digest:contentVersion(page.html)}],"page",page);
  const {workspace, online, contents} = await start("scope",scope);
  const current = await workspace.snapshots.prepare("page",[]);
  assert.equal(current.path_scope,"selection");
  assert.equal(await contents(current),"before");
  const edit = selectionEditTool(workspace,scope);
  assert.equal(edit.name, "edit_online_html");
  const receipt = await ok(edit,{id:"page",content:"after"});
  assert.equal(await contents(receipt),"after");
  online.put = async () => { throw Error("disk full"); };
  const warning = await ok(edit,{id:"page",content:"final"});
  assert.equal(warning.path,undefined);
  assert.match(warning.path_warning,/unavailable/);
  assert.equal(workspace.target("page").html,"<p>final</p>");
  await assert.rejects(contents(receipt),{code:"ENOENT"});
});

test("a redundant file hint for a current screenshot never changes image membership or version", async () => {
  const images = onlineImages();
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const current = {...doc, html:'<img src="data:image/png;base64,' + pixel + '">'};
  const workspace = onlineWorkspace([current, page], doc.id, null, {images});
  const tool = images.readTool(workspace, {input:["text","image"]});
  const [image_id] = workspace.readTarget({id:doc.id}).imageIds;
  const args = {id:doc.id, image_id, file:"html"};
  const result = await tool.execute(args);
  assert.ok(!result.isError, result.output[0].text);
  assert.equal(result.output[0].type, "image");
  assert.equal((await tool.execute({...args,version:3})).isError, true);
  assert.equal((await tool.execute({...args,id:page.id})).isError, true);
});

test("parent and child compare versions under one commit lock for every online file type", async () => {
  const {workspace, tools:files, table, contents} = await start("cas");
  const board = await ok(files.write_online_canvas, {parent_id:null, title:"Flow", elements:[]});
  const shared = sharedDrafts(true);
  const env = {}, child = {};
  const environment = {env, childEnvironment: async () => ({env:child})};
  const firstCommit = Promise.withResolvers();
  let waiting = 0;
  const harness = () => ({
    async waitForTask(id) {
      waiting++;
      if (id === 1) await firstCommit.promise;
      return {state:{outcome:{status:"completed"}}};
    }
  });
  const published = [];
  const work = {committedForTask: id => published.push(id)};
  const tools = shared.bind([...onlineFileTools(workspace), table, drawCanvasTool(workspace)], {environment, harness, work});
  let next = 0;
  const execute = (type, args, who) => tools.find(t => t.name === "edit_online_" + type)
    .execute(args, {env:who, conversationId:who === env ? 1 : 2, taskId:++next}, {});
  const cases = [
    ["html", "page", text => ({old_text:"before", new_text:text})],
    ["doc", "doc", text => ({append:true, content:"<p>"+text+"</p>"})],
    ["table", "book", text => ({operations:[{op:"set_cells",sheet:"Sheet1",cells:[{cell:"A1",value:text}]}]})],
    ["canvas", board.id, text => ({elements:[{id:"box",type:"rectangle",text}]})],
  ];
  for (const [type, id, edit] of cases) {
    const read = files["read_online_" + type];
    const before = await ok(read,{id,...(["doc", "html"].includes(type) ? {selection:false} : {})});
    const base = {id,base_version:before.content_version};
    assert.ok(base.base_version);
    const a = execute(type,{...base,...edit("Winner")}, env);
    const b = execute(type,{...base,...edit("Stale")}, child);
    const first = await a;
    assert.equal(first.isError,false,first.output[0].text);
    if (type === "html") {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(waiting,1);
      assert.deepEqual(published,[]);
      firstCommit.resolve();
    }
    const second = await b;
    assert.ok(second.isError);
    assert.match(second.output[0].text,/版本|base_version/);
    const unversioned = await execute(type,{id,...edit("Stale")}, env);
    assert.ok(unversioned.isError);
    const current = await ok(read,{id});
    assert.notEqual(current.content_version,before.content_version);
    assert.equal(current.content_version,JSON.parse(first.output[0].text).content_version);
    assert.match(await contents(current),/Winner/);
    assert.doesNotMatch(await contents(current),/Stale/);
  }
  assert.equal(waiting,12);
});
