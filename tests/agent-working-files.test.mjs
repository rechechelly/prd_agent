import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createWorkbook } from "../shared/workbook.mjs";
import { supersedeReviews, relatedFiles } from "../shared/chat-sessions.mjs";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-files-"));
process.env.XUYE_DATA = path.join(tmp, "test-data");
delete process.env.XUYE_REQUIRE_EXISTING_DATA;
after(async () => fs.rm(tmp, {recursive:true, force:true}));
const { onlineWorkspace } = await import("../server/workspace/online-files.mjs");
const { onlineImages } = await import("../server/workspace/online-images.mjs");
const { workingFiles } = await import("../server/workspace/working-files.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
const { sharedDrafts } = await import("../server/agent/shared-drafts.mjs");
const { loadSessionReviews } = await import("../server/agent/session-reviews.mjs");
const { searchTaskFiles, readTaskImport } = await import("../server/runtime/file-tools.mjs");
const { workbookBytes, readWorkingWorkbook } = await import("../server/workspace/working-workbook.mjs");
const { workingMarkup } = await import("../server/workspace/working-markup.mjs");
const { workspaceDelivery } = await import("../server/agent/draft-action.mjs");
const page = {id:"a",type:"交互 HTML",title:"Page",html:"<main>Old <button>OK</button></main>"};
const doc = {id:"b",type:"文档",title:"Brief",html:"<h1>PRD</h1>"};
const sheet = {id:"c",type:"表格",title:"Data",workbook:createWorkbook()};
const board = {id:"d",type:"画布",title:"Flow",scene:[]};
const body = (title, button = "OK") => "<main>" + title + " <button>" + button + "</button></main>";

async function fixture({docs = [page,doc,sheet,board], session = {id:"chat",messages:[]}, work, liveFiles} = {}) {
  work ??= path.join(await fs.mkdtemp(path.join(tmp,"session-")), "work");
  await fs.mkdir(work, {recursive:true});
  const images = onlineImages(), drafts = new Map();
  loadSessionReviews(drafts, docs, session);
  const initial = drafts.get("a")?.html ?? page.html;
  let current = initial;
  const readImportFile = (name, options) => readTaskImport(work, path.join(path.dirname(work),"inputs"),{},name,options);
  const ws = onlineWorkspace(docs,"a",{
    baseHtml:initial,read:()=>({html:current}), write:v=>{ current=v; },
  },{images, drafts, readImportFile});
  const api = ws.files = workingFiles(ws,work,{liveFiles});
  const a = await api.get("a");
  const read = (name, dir = work) => fs.readFile(path.join(dir,name),"utf8");
  const write = (name,data, dir = work) => fs.writeFile(path.join(dir,name),data);
  const child = async i => {
    const dir = path.join(path.dirname(work),"child-"+i);
    await fs.mkdir(dir);
    return dir;
  };
  return {api,ws,work,a,read,write,child,delivery:()=>workspaceDelivery(ws,page,initial,current)};
}

test("current file, linked checkout, search, edits, last valid submission and single-file receipts", async () => {
  const {a,ws,api,work,read,write,delivery} = await fixture();
  assert.equal(a.path,"files/a.html");
  assert.equal(await read(a.path),page.html);
  assert.equal(ws.list({parent_id:null}).total,4);
  assert.deepEqual(await fs.readdir(path.join(work,"files")),["a.html"]);
  const b = await api.get("b");
  assert.equal(b.path,"files/b.doc.html");
  assert.deepEqual(relatedFiles({sourceId:"a",messages:[{opened:api.opened()}]}),["a","b"]);
  assert.match(await searchTaskFiles(work,"grep",{pattern:"OK",path:"files"}),/a\.html:1/);
  assert.match(await searchTaskFiles(work,"find",{pattern:"*.doc.html"}),/b.doc.html/);
  await write(a.path,body("first"));
  assert.equal((await api.get("a")).status,"local_changes");
  assert.equal(delivery().proposed,null);
  assert.deepEqual(await api.pending(),["a"]);
  assert.equal((await api.commit({id:"a"})).status,"submitted_for_review");
  assert.equal((await api.commit({id:"a"})).status,"unchanged");
  assert.equal((await api.commit({id:"a",title:page.title,parent_id:null})).status,"unchanged");
  await write(a.path,body("second"));
  await api.commit({id:"a"});
  await write(a.path,"<script>layer.dataset_placeholder:</script>");
  await assert.rejects(api.commit({id:"a"}), /JavaScript line 1/);
  assert.equal(delivery().proposed,body("second"));
  assert.equal(delivery().base,page.html);
  assert.equal(page.html,body("Old"));
  await write(a.path,body("third"));
  await api.commit({id:"a"});
  assert.equal(delivery().proposed,body("third"));
  assert.deepEqual(await api.pending(),[]);
  const commit = onlineFileTools(ws,{}).find(t=>t.name==="commit_online_file");
  assert.throws(()=>commit.prepareArguments({list:[{id:"a"},{id:"b"}]}));
  assert.throws(()=>commit.prepareArguments({id:"a",content:"bad"}));
  await write(b.path,"<h1>More</h1>");
  await api.commit({id:"b"});
  assert.equal(delivery().workspaceChanges.length,1);
  assert.equal(delivery().workspaceChanges[0].base.html,doc.html);
  assert.equal(delivery().workspaceChanges[0].html,"<h1>More</h1>");
});

test("concurrent child commits share one draft, preserve both sides and permit re-commit", async () => {
  const {a,ws,work,child,write,read,delivery} = await fixture();
  const workers = await Promise.all([child(1),child(2)]);
  const e = {env:{cwd:work},childEnvironment:async i => ({env:{cwd:workers[i]}})};
  const tools = sharedDrafts().bind(onlineFileTools(ws,{}), {
    environment:e, harness:()=>({waitForTask:async()=>({state:{outcome:{status:"completed"}}})}),
    work:{committedForTask(){}},
  });
  const tool = (i, name) => tools.find(t=>t.name===name).execute({id:"a"},{
    env:{cwd:workers[i]}, conversationId:i, taskId:i,
  },{});
  await Promise.all([tool(0,"get_online_file"),tool(1,"get_online_file")]);
  await write(a.path,body("New"),workers[0]);
  await write(a.path,body("Old","Save"),workers[1]);
  const results = await Promise.all([tool(0,"commit_online_file"),tool(1,"commit_online_file")]);
  assert.equal(results.filter(r=>r.isError).length,1,JSON.stringify(results));
  const conflict = JSON.parse(results[1].output[0].text);
  assert.equal(conflict.status,"version_conflict");
  assert.equal(await read(conflict.path,workers[1]),body("New"));
  for (const dir of [workers[1],work]) {
    assert.equal(await read(conflict.base_path,dir),page.html);
    assert.equal(await read(conflict.local_path,dir),body("Old","Save"));
  }
  assert.equal(delivery().proposed,body("New"));
  await write(conflict.path,body("New","Save"),workers[1]);
  const retry = await tool(1,"commit_online_file");
  assert.equal(retry.isError,false,JSON.stringify(retry));
  assert.equal(delivery().proposed,body("New","Save"));
  assert.equal(delivery().base,page.html);
  assert.equal((await ws.files.get("a")).path,a.path);
  assert.equal(await read(a.path),body("New","Save"));
});

test("new files have stable IDs, directory checks and repeatable commits", async () => {
  const {api,ws,write} = await fixture();
  await write("prototype.html",body("hello"));
  const args = {title:"Demo",parent_id:null,type:"html",path:"prototype.html"};
  const first = await api.commit(args);
  assert.ok(first.id);
  assert.equal(first.path,"files/"+first.id+".html");
  await write(first.path,body("updated"));
  await api.commit({id:first.id});
  assert.equal(ws.entries.length,1);
  assert.equal(ws.entries[0].html,body("updated"));
  await assert.rejects(api.commit(args), /同名/);
  await api.commit({...args,type:"document",path:"brief.html"}).then(()=>assert.fail("Missing path accepted"),e=>assert.match(e.message,/missing|No such file/i));
  await write("brief.html","<h1>Demo</h1><p>Open</p>");
  const next = await api.commit({...args,type:"document",path:"brief.html"});
  assert.notEqual(next.id,first.id);
  const folder = await api.commit({type:"folder",parent_id:null,title:"Other"});
  await api.commit({id:next.id,parent_id:folder.id,title:"Moved"});
  assert.equal(ws.source({id:next.id}).parent,folder.id);
  assert.equal(ws.source({id:next.id}).title,"Moved");
});

test("a new file stays in the owning session until accepted, including lazy directory reloads",async()=>{
  const {expandWorkspace, workspaceIndex, filesOf, reviewFilesOf, fileDetail} = await import("../server/workspace/state.mjs");
  const owner={id:"owner",sourceId:"a",messages:[{written:["n"],opened:["n"]}]};
  const proposal={id:"n",title:"New",parent:"a",pendingCreate:"owner",type:"文档",html:"<p></p>",
    externalReviews:[{chatId:"owner",proposed:"<p>Updated</p>",base:"<p></p>"}]};
  const state=expandWorkspace({docs:[page,proposal],folders:[],chats:[owner]});
  assert.deepEqual(filesOf(state).map(f=>f.id),["a"]);
  assert.equal(reviewFilesOf(state,"other").length,1);
  assert.equal(reviewFilesOf(state,"owner").length,2);
  assert.equal(fileDetail(state,"n").chats[0].id,"owner");
  const lazy=workspaceIndex(state);
  assert.equal(lazy.docs[1].pendingCreate,"owner");
  assert.equal(lazy.docs[1].deferred,true);
  const refreshed=expandWorkspace(lazy,state);
  assert.equal(refreshed.pendingFiles[0].externalReviews[0].proposed,"<p>Updated</p>");
  const deleted=expandWorkspace({...workspaceIndex(state),chats:[]},state);
  assert.equal(deleted.pendingFiles,undefined);
  assert.deepEqual(filesOf(deleted).map(f=>f.id),["a"]);
  const accept=workspaceIndex(refreshed,new Set(["n"]));
  delete accept.docs[1].pendingCreate;
  accept.docs[1].html=proposal.externalReviews[0].proposed;
  delete accept.docs[1].externalReviews;
  const final=expandWorkspace(accept,refreshed);
  assert.equal(final.pendingFiles,undefined);
  assert.equal(filesOf(final)[1].html,"<p>Updated</p>");
  assert.equal(fileDetail(final,"n").chats[0].id,"owner");
});

test("deletions are explicit proposals on saved leaves and do not destroy local or online data",async()=>{
  const {api,ws,delivery,read,write}=await fixture();
  const b=await api.get("b");
  await assert.rejects(api.commit({delete:true}),/only takes id/);
  await assert.rejects(api.commit({id:"b",title:"New",delete:true}),/only takes id/);
  await write(b.path,"<p>Local</p>");
  await assert.rejects(api.commit({id:"b",delete:true}),/local edits/);
  await write(b.path,doc.html);
  const receipt=await api.commit({id:"b",delete:true});
  assert.equal(receipt.action,"delete");
  assert.equal(receipt.status,"submitted_for_review");
  assert.equal(ws.source({id:"b"}).html,doc.html);
  assert.equal(await read(b.path),doc.html);
  assert.deepEqual(delivery().workspaceChanges.map(c=>[c.id,c.delete]),[["b",true]]);
  await assert.rejects(api.commit({id:"b",delete:true}),/already pending/);
  const parent=await fixture({docs:[page,{...doc,parent:"a"}]});
  await assert.rejects(parent.api.commit({id:"a",delete:true}),/children/);
  const draft=await fixture({docs:[{...page,pendingCreate:"chat"}]});
  await assert.rejects(draft.api.commit({id:"a",delete:true}),/saved file/);
  const folder={id:"folder",title:"Plans",type:"文件夹"};
  const grouped=await fixture({docs:[page,folder],liveFiles:()=>[page,folder]});
  await assert.rejects(grouped.api.commit({id:folder.id,delete:true}),/folders/);
  const stale=await fixture({liveFiles:()=>[{...page,html:body("new")} ]});
  await assert.rejects(stale.api.commit({id:"a",delete:true}),/changed/);
  assert.equal(stale.delivery().workspaceChanges,undefined);
});

test("document schema, cell formulas and inline JS fail with actionable locations",async()=>{
  const {api,ws,write,read} = await fixture();
  const b = await api.get("b");
  const table = f => '<table><tr><td><p>2</p></td><td><p>3</p></td><td data-formula="'+f+'"><p>0</p></td></tr></table>';
  for (const [html,match] of [
    ["<html><script>alert(1)</script></html>", /Line 1/],
    ["<p onclick='oops()'>x</p>",/executable/],
    ["<p><img></p>", /media/],
    ['<img data-prd-shot="page">', /embed_view_screenshots/],
    ['<video data-video-id="' + "a".repeat(64) + '"></video>', /Unknown video/],
    ["<table><tr><td>1</td></tr><tr><td>1</td><td>2</td></tr></table>", /rectangular/],
    [table("=1/0"), /C1/],
  ]) {
    await write(b.path,html);
    await assert.rejects(api.commit({id:"b"}),match);
    assert.equal(ws.changes.length,0);
  }
  await write(b.path,table("=A1+B1"));
  await api.commit({id:"b"});
  assert.match(ws.source({id:"b"}).html,/>5</);
  assert.equal(await read(b.path),ws.source({id:"b"}).html);
  await assert.rejects(workingMarkup("<div>Hi",false),/missing/);
  await assert.rejects(workingMarkup("<main>",false,{},page.html),/missing/);
  await assert.rejects(workingMarkup("<script type='module'>\nlet x = ;</script>",false),/line 2/);
  await assert.rejects(workingMarkup("<script>\n"+"\n".repeat(2211)+"layer.dataset_placeholder:</script>",false),/line 2213/);
});

test("real XLSX, formula feedback, stable sheet ID and no workbook change after reverting",async()=>{
  const {api,ws,write,work} = await fixture();
  const c = await api.get("c");
  const original = await fs.readFile(path.join(work,c.path));
  assert.equal(original.slice(0,2).toString(),"PK");
  await write(c.path,"CSV,not Excel");
  await assert.rejects(api.commit({id:"c"}), /Invalid XLSX/);
  function book(formula) {
    return {sheets:[{id:"sheet-1",name:"Sales",cells:{A1:{value:2},B1:{value:3},C1:{formula}}}]};
  }
  await write(c.path,await workbookBytes(book("=1/0")));
  await assert.rejects(api.commit({id:"c"}), /C1/);
  assert.equal(ws.changes.length,0);
  await write(c.path,await workbookBytes(book("=A1+B1")));
  const result = await api.commit({id:"c"});
  assert.deepEqual(result.formulas,[{cell:"Sales!C1",value:5}]);
  assert.equal(ws.changes[0].workbook.sheets[0].id,"sheet-1");
  assert.equal(ws.changes[0].workbook.sheets[0].cells.C1.formula,"=A1+B1");
  await write(c.path,original);
  await api.commit({id:"c"});
  assert.deepEqual(ws.changes,[]);
});

test("canvas JSON can be corrected and resubmitted by id",async()=>{
  const {api,ws,write} = await fixture();
  const d = await api.get("d");
  const rectangle = {type:"rectangle",id:"start",width:120,height:48,x:1,y:2,text:"Start"};
  const canvas = (...elements) => JSON.stringify({type:"excalidraw",version:2,elements,files:{}});
  await write(d.path,canvas({...rectangle,width:0}));
  await assert.rejects(api.commit({id:"d"}), /positive/);
  assert.equal(ws.changes.length,0);
  await write(d.path,canvas(rectangle));
  await api.commit({id:"d"});
  await write(d.path,canvas({...rectangle,text:"Changed"}));
  await api.commit({id:"d"});
  assert.equal(ws.changes.length,1);
  assert.equal(ws.changes[0].drawing.elements[0].text,"Changed");
  await write(d.path,canvas());
  await api.commit({id:"d"});
  assert.deepEqual(ws.changes,[]);
});

test("same-session latest review replaces only the corresponding changes",async()=>{
  const m = {fileId:"a",base:page.html,proposed:body("prior")};
  const session = {id:"one",sourceId:"a",messages:[m]};
  const other = {chatId:"two",base:doc.html,proposed:"<p>other</p>"};
  const b = {...doc,externalReviews:[other,{chatId:"one",base:doc.html,proposed:"<p>prior</p>",runId:"past"}]};
  const {api,a,write,read,delivery} = await fixture({docs:[page,b],session});
  assert.equal(await read(a.path),body("prior"));
  const path = (await api.get("b")).path;
  assert.equal(await read(path),"<p>prior</p>");
  await write(a.path,body("latest"));
  await api.commit({id:"a"});
  await write(path,"<p>latest</p>");
  await api.commit({id:"b"});
  const final = {chatId:"one",base:doc.html,proposed:"<p>latest</p>",runId:"current"};
  b.externalReviews.push(final);
  supersedeReviews(session,[page,b],api.submitted(),"current");
  assert.equal(m.proposed,undefined);
  assert.equal(delivery().base,page.html);
  assert.equal(delivery().proposed,body("latest"));
  assert.deepEqual(b.externalReviews,[other,final]);
});

test("unsafe paths, hard links and changed online versions cannot be submitted", async () => {
  let live = [page];
  const {a,api,work,write} = await fixture({liveFiles:()=>live});
  for (const path of ["../source.html","/tmp/source.html","files/a.html"]) {
    await assert.rejects(api.commit({path,type:"html",title:"x",parent_id:null}));
  }
  const local = path.join(work,a.path);
  await fs.symlink(local,path.join(work,"symlink.html"));
  await assert.rejects(api.commit({path:"symlink.html",type:"html",title:"x",parent_id:null}));
  await fs.link(local,path.join(work,"hardlink.html"));
  await assert.rejects(api.commit({id:"a"}));
  await fs.unlink(path.join(work,"hardlink.html"));
  await write(a.path,body("updated"));
  live = [{...page,html:body("other")}];
  await assert.rejects(api.commit({id:"a"}),/user updated/i);
});

test("media imports survive a repeat edit without re-uploading resources", async ()=>{
  const {api,ws,write,read,a} = await fixture();
  const b = await api.get("b");
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  await write("sample.png",Buffer.from(image,"base64"));
  // The resource store classifies MP4 by its ftyp box. No player is needed.
  await write("sample.mp4",Buffer.from("000000106674797069736f6d00000001","hex"));
  await write(b.path,'<p>Caption</p><img src="sample.png"><video src="sample.mp4"></video>');
  const receipt = await api.commit({id:b.id});
  assert.equal(receipt.normalized,true);
  const body = await read(b.path);
  assert.equal(body,ws.source({id:b.id}).html);
  assert.match(body,/<img src="https?:\/\/[^"]+\/api\/resources\/[a-f0-9]{64}"/);
  assert.doesNotMatch(body,/base64/);
  assert.match(body,/data-video-id="[a-f0-9]{64}"/);
  await write(b.path,body.replace("Caption","Revised caption"));
  await api.commit({id:b.id});
  assert.equal(ws.source({id:b.id}).html,body.replace("Caption","Revised caption"));
  const url = /<img src="([^"]+)"/.exec(body)[1];
  const source = '<main><img src="sample.png"><img src="data:image/png;base64,' + image +
    '"><style>.cover{background:url(data:image/png;base64,' + image + ')}</style></main>';
  await write(a.path,source);
  const result = await api.commit({id:a.id});
  assert.equal(result.normalized,true);
  const markup = source.replace("sample.png",url).replaceAll("data:image/png;base64,"+image,url);
  assert.equal(await read(a.path),markup);
  assert.equal(ws.source({id:a.id}).html,markup);
  assert.deepEqual((await api.get(a.id)).image_urls,[url]);
  for (const group of ["images","videos"])
    assert.equal((await fs.readdir(path.join(process.env.XUYE_DATA,"resources",group))).length,1);
});

test("XLSX roundtrips preserve default styles, dates, filters, merges and stable sheet IDs", async ()=>{
  const book={sheets:[
  {id:'s1',name:'Ledger',freeze:{rows:1,columns:0},cells:{
    A1:{value:"供应商",style:{bold:true,background:"#eeffff",color:"#000000",align:"center",wrap:true}},
    B1:{value:"金额"},C1:{value:"日期"},D1:{value:"两倍金额"},A2:{value:"Cloud"},
    B2:{value:200.5,style:{format:'currency'}},C2:{value:45700,style:{format:'date'}},
    D2:{formula:'=B2*2'},A3:{value:'Check'},B3:{value:32}
  },merges:['A4:B4'],columnWidths:{A:32},rowHeights:{1:23},filterRange:'A1:D3',filterHeaderRow:1},
  {id:'s2',name:'Summary',cells:{A1:{formula:'=SUM(Ledger!B2:B3)'},A2:{value:'retained'}}}
  ]};
  const reread = await readWorkingWorkbook(await workbookBytes(book),book);
  assert.equal(reread.workbook, book);
  const copy = structuredClone(book);
  copy.sheets[0].cells.B3.value = 39;
  copy.sheets.unshift({id:"new",name:"Overview",cells:{A1:{value:"Inserted"}}});
  const {workbook} = await readWorkingWorkbook(await workbookBytes(copy),book);
  assert.equal(workbook.sheets[1].id,"s1");
  assert.equal(workbook.sheets[1].cells.B3.value,39);
  for (const key of ["A1","B2","C2","D2"]) assert.equal(workbook.sheets[1].cells[key],book.sheets[0].cells[key]);
  assert.equal(workbook.sheets[2],book.sheets[1]);
});

test("a peer sees updated native canvas labels, can build upon them, and cannot silently lose unsupported edits",async()=>{
  const rect = {id:"one",type:"rectangle",x:20,y:40,width:120,height:70,angle:0,backgroundColor:"#ffffff"};
  const label = {id:"label",type:"text",x:25,y:45,width:100,height:35,containerId:"one",text:"Start",originalText:"Start"};
  const {api,ws,read,write,child} = await fixture({docs:[page,{...board,scene:[rect,label]}]});
  const d = await api.get(board.id);
  const capture = JSON.parse(await read(d.path));
  capture.elements[0].angle = 2;
  capture.elements[0].x = 45;
  await write(d.path,JSON.stringify(capture));
  await assert.rejects(api.commit({id:d.id}),/one.angle/);
  capture.elements[0].angle = 0;
  capture.elements[0].backgroundColor = "#ddffaa";
  capture.elements[1].text = "Proceed";
  await write(d.path,JSON.stringify(capture));
  await api.commit({id:d.id});
  const work = await child(1);
  await api.get(d.id,work);
  const peer = JSON.parse(await read(d.path,work));
  assert.equal(peer.elements[1].originalText,"Proceed");
  assert.equal(peer.elements[0].backgroundColor,"#ddffaa");
  peer.elements[1].originalText = "Finish";
  await write(d.path,JSON.stringify(peer),work);
  await api.commit({id:d.id},work);
  const change = ws.source({id:d.id}).drawing.elements[0];
  assert.equal(change.x,45);
  assert.equal(change.text,"Finish");
  assert.equal(change.fill,"#ddffaa");
});

test("refreshing a checked-out file before commit still exposes the recovery pair to the coordinator",async()=>{
  const {api,a,read,write,child} = await fixture();
  const worker = await child(1);
  await api.get(a.id,worker);
  await write(a.path,body("Old","Changed"),worker);
  await write(a.path,body("Title"));
  await api.commit({id:a.id});
  const info = await api.get(a.id,worker);
  assert.equal(info.status,"version_conflict");
  assert.equal(await read(info.local_path),body("Old","Changed"));
  assert.equal(await read(info.base_path),page.html);
  assert.equal(await read(info.path,worker),body("Title"));
  assert.equal(api.conflicts().length,1);
  await write(a.path,body("Title","Changed"));
  await api.commit({id:a.id});
  assert.equal(api.conflicts().length,0);
});
