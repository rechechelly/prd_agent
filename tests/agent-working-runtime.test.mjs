// Run the real Pi harness, tools, checkpoints and result adapters. Only the
// model is scripted, over loopback SSE. No provider key or production data.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {call, commit, edit, example, local, plain, provider, sessionFor, toolResults} from "./agent-fixture.mjs";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"ps-pi-"));
process.env.XUYE_DATA = tmp;
delete process.env.XUYE_REQUIRE_EXISTING_DATA;
after(async () => fs.rm(tmp,{recursive:true,force:true}));
const {contentVersion} = await import("../server/workspace/online-files.mjs");
const { runAgent } = await import("../server/agent/run.mjs");
const { agentHistory } = await import("../server/agent/history.mjs");
async function send(config,doc,session,question,docs=[doc],refs=[]) {
  const req = {question,refs,requestId:randomUUID(),attemptId:randomUUID()};
  const response = await runAgent({doc,session,docs,liveFiles:()=>docs},req,config);
  session.conversationId = response.conversationId;
  session.messages.push({...response,q:question,requestId:req.requestId,fileId:doc.id});
  return response;
}

test("the tool catalog and model agree on session files and private temporary paths", async t=>{
  const {agentCatalog} = await import("../server/agent/tools.mjs");
  const {taskPathHint} = await import("../server/runtime/file-tools.mjs");
  const doc = example();
  const {config,requests} = await provider(t,()=>"Ready.");
  await send(config,doc,sessionFor(doc),"Where are the working files?");
  const catalog = agentCatalog().tools;
  for (const name of ["bash","read","write","edit"]) {
    const shown = catalog.find(tool=>tool.name===name).description;
    const sent = requests[0].tools.find(tool=>tool.function.name===name).function.description;
    assert.match(shown,/session working directory.*files\//,name);
    assert.ok(shown.includes(taskPathHint()),name);
    assert.equal(sent,shown,name);
  }
  assert.match(taskPathHint("linux"),/private \/tmp only for temporary files.*cannot be submitted/);
  assert.match(taskPathHint("darwin"),/\/tmp is unavailable/);
});

test("Pi edits the current HTML locally, submits, resumes the same draft, and links another file", {timeout:30000},async t=>{
  const a = example(), b = {...example(),title:"Dashboard"};
  const session = sessionFor(a);
  const steps = [
    edit(a.id,"Add","Add course"),commit(a.id,"已添加"),
    call("get_online_file",{id:b.id}),edit(b.id,"Courses","Other"),commit(b.id),
    edit(a.id,"Add course","Publish"),commit(a.id,"已发布"),
  ];
  const {config,requests} = await provider(t,(_request,i)=>steps[i]);
  const r = await send(config,a,session,"把按钮换成 Add course",[a,b]);
  assert.equal(r.proposed,a.html.replace("Add","Add course"));
  assert.equal(r.answer,"已添加");
  assert.equal(requests.length,2);
  const names = requests[0].tools.map(t=>t.function.name);
  assert.ok(names.includes("commit_online_file"));
  assert.equal(names.length,13);
  assert.ok(!names.some(name=>/^(read|write|edit|grep)_online_/.test(name)));
  assert.ok(plain(requests[0].messages.at(-1).content).includes(local(a.id)));
  const next = await send(config,a,session,"将按钮改成 Publish，另一个页面的标题改成 Other",[a,b]);
  assert.equal(next.proposed,a.html.replace("Add","Publish"));
  assert.equal(next.base,a.html);
  assert.equal(next.workspaceChanges[0].html,b.html.replace("Courses","Other"));
  assert.deepEqual(next.opened,[a.id,b.id]);
  assert.deepEqual(next.submitted,[b.id,a.id]);
  assert.equal(agentHistory(a.id,session.id).turns.length,2);
});

test("failed validation with final_answer does not terminate the model before a successful repair", {timeout:30000},async t=>{
  const a = example();
  const bad = "<script>const a = ;</script>";
  const steps = [
    call("write",{path:local(a.id),content:bad}),commit(a.id,"premature"),
    edit(a.id,"= ;","= 1;"),commit(a.id,"Corrected"),
  ];
  const {config,requests} = await provider(t,(_request,i)=>steps[i]);
  const result = await send(config,a,sessionFor(a),"Fix the page");
  assert.match(toolResults(requests[2].messages).at(-1),/JavaScript line 1/);
  assert.equal(result.answer,"Corrected");
  assert.equal(result.proposed,bad.replace("= ;","= 1;"));
});

for (const mode of ["child merges","parent recovers an omitted conflict","unresolved changes stay explicit"])
  test("parallel Pi children: " + mode, {timeout:30000},async t=>{
  const solveInChild = mode === "child merges";
  const ignored = mode === "unresolved changes stay explicit";
  const a = example();
  const session = sessionFor(a);
  const ready = Promise.withResolvers(), both = new Set();
  const childErrors = [];
  let summaries, winner, merged, reminded = false;
  const {config} = await provider(t,async request=>{
    const {messages} = request;
    const child = !request.tools.some(tool=>tool.function.name==="subagent");
    const results = toolResults(messages);
    if (child) {
      const first = plain(messages.find(m=>m.role==="user").content);
      const ordinal = first.includes("WorkerAlpha") ? "alpha" : "beta";
      const change = ordinal==="alpha" ? ["Courses","Training"] : ["Add","New"];
      if (results.length===0) return call("get_online_file",{id:a.id});
      if (results.length===1) {
        both.add(ordinal);
        if (both.size===2) ready.resolve();
        await ready.promise;
        return edit(a.id,...change);
      }
      if (results.length===2) return commit(a.id);
      if (results.length===3) {
        const receipt = JSON.parse(results[2]);
        if (receipt.status==="submitted_for_review") {
          winner = ordinal;
          return "OK";
        }
        assert.equal(receipt.status,"version_conflict");
        assert.equal(receipt.id,a.id);
        assert.equal(receipt.path,local(a.id));
        assert.ok(receipt.base_path && receipt.local_path);
        childErrors.push(receipt);
        if (!solveInChild) return "Nothing to report.";
        return edit(a.id,...change);
      }
      if (results.length===4) return commit(a.id);
      if (results.length===5) {
        merged = JSON.parse(results[4]);
        return "Merged";
      }
    } else {
      if (results.length===0) return call("subagent",{tasks:[
        {task:"WorkerAlpha rename heading",context:a.id},{task:"WorkerBeta rename button",context:a.id},
      ]});
      if (results.length===1) {
        summaries = JSON.parse(results[0]);
        if (solveInChild) return "Done";
        if (!reminded) {
          // A premature final answer must return control to the coordinator.
          reminded = true;
          return "Done";
        }
        assert.match(plain(messages.at(-1).content),/Unresolved edits/);
        if (ignored) return "All finished.";
        const unresolved = summaries.flatMap(r=>r.files??[]).find(f=>f.status==="version_conflict");
        assert.equal(unresolved?.local_path,childErrors[0].local_path);
        return call("get_online_file",{id:a.id});
      }
      if (results.length===2) return call("read",{path:childErrors[0].local_path});
      if (results.length===3) {
        assert.match(results[2],winner==="alpha" ? /New/ : /Training/);
        return edit(a.id,...(winner==="alpha" ? ["Add","New"] : ["Courses","Training"]));
      }
      if (results.length===4) return commit(a.id);
      if (results.length===5) return "Merged";
    }
    throw Error("Unexpected execution step: "+JSON.stringify(results).slice(-1000));
  });
  const response = await send(config,a,session,"Update the heading and button separately");
  assert.ok(winner);
  assert.equal(childErrors.length,1);
  assert.equal(summaries.length,2);
  assert.equal(summaries.flatMap(s=>s.files || []).filter(f=>f.status==="submitted_for_review").length,solveInChild ? 2 : 1);
  if (solveInChild) assert.equal(merged.status,"submitted_for_review");
  if (ignored) {
    assert.match(response.answer,/未合并/);
    assert.equal(response.proposed,winner==="alpha" ? a.html.replace("Courses","Training") : a.html.replace("Add","New"));
  } else assert.equal(response.proposed,"<main>Training <button>New</button></main>");
  assert.equal(response.base,a.html);
  assert.deepEqual(response.submitted,[a.id]);
});

test("the first of two edited files cannot finish the turn early", {timeout:30000}, async t=>{
  const a = example(), b = {...example(),title:"Other"};
  const steps = [
    call("get_online_file",{id:b.id}),
    edit(a.id,"Add","Create"), edit(b.id,"Add","Duplicate"),
    commit(a.id,"Already done"), commit(b.id,"Both submitted"),
  ];
  const {config,requests} = await provider(t,(_,i)=>steps[i]);
  const r = await send(config,a,sessionFor(a),"Update both buttons",[a,b]);
  assert.deepEqual(JSON.parse(toolResults(requests[4].messages).at(-1)).unsubmitted_ids,[b.id]);
  assert.equal(r.answer,"Both submitted");
  assert.deepEqual(r.submitted,[a.id,b.id]);
});

test("the live HTML selection stays scoped and preserves surrounding markup", {timeout:30000}, async t=>{
  const a = example(), start = a.html.indexOf("Add");
  const ref = {kind:"range",id:a.id,title:a.title,text:"Add",start,end:start+3,digest:contentVersion(a.html)};
  const {config,requests} = await provider(t,(_,i)=>[
    call("get_online_file",{id:a.id}),call("edit_selection",{id:a.id,content:"Create"}),"Updated",
  ][i]);
  const r = await send(config,a,sessionFor(a),"Change the selected label to Create",[a],[ref]);
  const names = requests[0].tools.map(t=>t.function.name);
  assert.ok(names.includes("edit_selection"));
  assert.ok(!names.includes("commit_online_file") && !names.includes("subagent"));
  assert.equal(JSON.parse(toolResults(requests[1].messages).at(-1)).path_scope,"selection");
  assert.equal(r.proposed,a.html.replace("Add","Create"));
});

test("document cell selections can be edited and cannot write outside the range", {timeout:30000}, async t=>{
  const a = {...example(),type:"文档",html:"<p>Overview</p><table><tr><td><p>2</p></td><td><p>3</p></td></tr></table>"};
  const digest = contentVersion(a.html);
  const ref = {kind:"range",id:a.id,title:a.title,text:"2",digest,tableIndex:0,cells:[{address:"A1",row:0,column:0,sample:"2"}]};
  const update = cell=>call("edit_selection",{id:a.id,base_version:digest,operations:[{op:"set_cells",table:"T1",cells:[{cell,value:5}]}]});
  const {config,requests} = await provider(t,(_,i)=>[update("B1"),update("A1"),"Updated"][i]);
  const r = await send(config,a,sessionFor(a),"将选中单元格设为 5",[a],[ref]);
  assert.match(toolResults(requests[1].messages).at(-1),/选区|选中|范围/);
  assert.match(r.proposed,/<p>5<\/p><\/td><td><p>3<\/p>/);
});

test("an unchanged first commit cannot pass as a delivery and the agent can repair it", {timeout:30000},async t=>{
  const a=example();
  const sequence=[commit(a.id,"Mistaken success"),edit(a.id,"Add","Create"),commit(a.id,"Done")];
  const {config,requests}=await provider(t,(_,i)=>sequence[i]);
  const r=await send(config,a,sessionFor(a),"Rename the Add button to Create");
  assert.match(toolResults(requests[1].messages).at(-1),/unchanged.*No review was submitted/);
  assert.equal(r.toolCalls[0].status,"failed");
  assert.deepEqual(r.submitted,[a.id]);
  assert.equal(r.proposed,a.html.replace("Add","Create"));
});

test("a user's subsequent save becomes the next turn's working base", {timeout:30000}, async t=>{
  const a = example(), chat = sessionFor(a);
  const steps = [edit(a.id,"Add","A1"),commit(a.id,"Done"),
    edit(a.id,"User edit","Agent edit"),commit(a.id,"Updated")];
  const {config} = await provider(t,(_,i)=>steps[i]);
  await send(config,a,chat,"Change the button to A1");
  const manual = {...a,html:"<main>Manual page <button>User edit</button></main>"};
  const r = await send(config,manual,chat,"Change the button to Agent edit");
  assert.equal(r.base,manual.html);
  assert.equal(r.proposed,manual.html.replace("User edit","Agent edit"));
});

test("a fork keeps the latest submitted contents and paths after parent deletion", {timeout:30000},async t=>{
  const {forkSession} = await import("../server/agent/branches.mjs");
  const {sessionStore} = await import("../server/agent/history.mjs");
  const {removeTranscript} = await import("../server/agent/queue.mjs");
  const a = example(), chat = sessionFor(a);
  let created;
  const {config} = await provider(t,(_,i)=>[
    edit(a.id,"Add","Parent"),commit(a.id),
    call("write",{path:"new.html",content:"<button>Initial</button>"}),
    call("commit_online_file",{path:"new.html",type:"html",title:"New",parent_id:null,final_answer:"Two files"}),
    edit(a.id,"Parent","Child"),commit(a.id),
    edit(created?.id,"Initial","Branch"),commit(created?.id,"Forked"),
  ][i]);
  const first = await send(config,a,chat,"Update the button and create a separate HTML page");
  created = first.workspaceFiles[0];
  const other = {...created,html:"",externalReviews:[{chatId:chat.id,base:"",proposed:created.html}]};
  const fork = await forkSession(chat,0,"assistant");
  await removeTranscript(sessionStore(chat));
  const second = await send(config,a,fork,"Update both pages again",[a,other]);
  assert.equal(second.base,a.html);
  assert.equal(second.proposed,a.html.replace("Add","Child"));
  assert.equal(second.workspaceChanges[0].id,created.id);
  assert.equal(second.workspaceChanges[0].html,"<button>Branch</button>");
  assert.equal(second.workspaceChanges[0].base.html,"");
});

test("find, grep and the native bash command work on the very same HTML checkout", {timeout:30000},async t=>{
  const a = example();
  const steps = [
    call("find",{pattern:"*.html"}),
    call("grep",{literal:true,pattern:"<button>",path:local(a.id)}),
    call("bash",{command:"python3 -c 'from pathlib import Path; f=Path(\""+local(a.id)+"\"); f.write_text(f.read_text().replace(\"Add\",\"Created\"))'"}),
    commit(a.id,"Submitted"),
  ];
  const {config,requests} = await provider(t,(_,i)=>steps[i]);
  const r = await send(config,a,sessionFor(a),"Change Add to Created");
  assert.ok(toolResults(requests[1].messages).at(-1).includes(local(a.id)));
  assert.ok(toolResults(requests[2].messages).at(-1).includes("<button>Add</button>"));
  assert.equal(r.proposed,a.html.replace("Add","Created"));
  assert.equal(requests.length,steps.length);
});

test("references materialize independently, listing alone never checks out all files", {timeout:30000},async t=>{
  const a = example(), b = {...example(),type:"文档",title:"Plan",html:"<ul><li>Original</li></ul>"};
  const c = {...example(),title:"Unused"};
  const path = "files/"+b.id+".doc.html";
  const {config,requests} = await provider(t,(_,i)=>[
    call("list_online_files",{}),call("find",{pattern:"*.html"}),call("read",{path}),
    call("edit",{path,edits:[{oldText:"Original",newText:"Revised"}]}),commit(b.id,"Updated"),
  ][i]);
  const r = await send(config,a,sessionFor(a),"Update only the referenced document",[a,b,c],[{kind:"file",id:b.id}]);
  assert.ok(plain(requests[0].messages.at(-1).content).includes(path));
  const all = JSON.parse(toolResults(requests[1].messages).at(-1));
  assert.deepEqual(all.files.map(f=>f.type),["html","document","html"]);
  assert.equal(all.total,3);
  assert.ok(all.files.every(f=>!f.path && !f.content));
  const files = toolResults(requests[2].messages).at(-1);
  assert.ok(files.includes(path) && files.includes(local(a.id)) && !files.includes(c.id));
  assert.match(toolResults(requests[3].messages).at(-1),/Original/);
  assert.equal(r.proposed,null);
  assert.equal(r.workspaceChanges[0].html,b.html.replace("Original","Revised"));
  assert.deepEqual(new Set(r.opened),new Set([a.id,b.id]));
  assert.deepEqual(r.submitted,[b.id]);
});

test("a referenced online file has a usable path before any tool call and can be refreshed by ID", async t=>{
  const a = example(), b = {...example(),type:"文档",parent:a.id,title:"发布规则",html:"<p>"+"示例".repeat(9000)+"</p>"};
  const session = sessionFor(a), question = "参考发布规则检查课程列表";
  const file = "files/"+b.id+".doc.html";
  const {config,requests} = await provider(t,(_,i)=>[
    call("find",{pattern:"*.doc.html"}), call("get_online_file",{id:b.id}), "Checked.",
  ][i]);
  const result = await send(config,a,session,question,[a,b],[{kind:"file",id:b.id,title:"旧名称"}]);
  const prompt = plain(requests[0].messages.at(-1).content);
  assert.match(prompt,/get_online_file\(\{id\}\).*returned path/);
  const refs = JSON.parse(prompt.match(/\nReferences: (.*)\nUser: /)[1]);
  assert.deepEqual(refs,[{kind:"file",title:b.title,type:"document",id:b.id,path:file}]);
  assert.ok(toolResults(requests[1].messages).at(-1).includes(file));
  assert.deepEqual(JSON.parse(toolResults(requests[2].messages).at(-1)),
    {id:b.id,title:b.title,type:"document",parent_id:a.id,path:file});
  assert.equal(agentHistory(a.id,session.id).turns[0].q,question);
  assert.deepEqual(result.submitted,[]);
});

test("quoted formulas include the value and refer to a real XLSX file", {timeout:30000}, async t=>{
  const workbook = {sheets:[{id:"usage",name:"Usage",cells:{A1:{value:2},B1:{value:3},C1:{formula:"=A1+B1"}}}]};
  const a = {...example(),type:"表格",workbook};
  delete a.html;
  const ref = {kind:"sheet_range",id:a.id,sheet:"usage",version:contentVersion(JSON.stringify(workbook)),ranges:["A1:C1"]};
  const {config,requests} = await provider(t,(_,i)=>[call("find",{pattern:"*.xlsx"}),"5"][i]);
  const r = await send(config,a,sessionFor(a),"C1 的结果是多少？",[a],[ref]);
  const prompt = plain(requests[0].messages.at(-1).content);
  assert.doesNotMatch(prompt,/get_online_file/);
  assert.match(prompt,/=A1\+B1/);
  assert.match(prompt,/"value":5/);
  assert.ok(toolResults(requests[1].messages).at(-1).includes("files/"+a.id+".xlsx"));
  assert.deepEqual(r.submitted,[]);
  assert.equal(r.answer,"5");
});

test("Pi sends static image URLs for uploads, selected document images and explicit inspections", {timeout:30000}, async t => {
  const {uploadAttachment} = await import("../server/attachments/attachments.mjs");
  const {storeImage} = await import("../server/attachments/image-store.mjs");
  const {Readable} = await import("node:stream");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  const request = Object.assign(Readable.from([png]),{headers:{"content-type":"image/png"}});
  const upload = await uploadAttachment(request,"preview.png");
  const second = await storeImage(Buffer.concat([png,Buffer.from("second")]));
  const doc = {...example(),type:"文档",html:'<p>Sample</p><img src="'+upload.image_url+'"><p>More</p><img src="'+second.url+'">'};
  const file = {...example(),html:'<main><img src="'+second.url+'"><video src="'+upload.image_url+'"></video>'+
    '<a href="'+upload.image_url+'">Link only</a></main>'};
  const {config,requests} = await provider(t,(_request,i)=>[
    call("get_online_file",{id:file.id,image_url:second.url}),
    "Done.", "Selected.", "Legacy.",
    call("read",{path:"upload-"+upload.id+".png"}), "Inspected.",
    call("get_online_file",{id:file.id,image_url:upload.image_url}),
    call("get_online_file",{id:file.id}), "Rejected."
  ][i]);
  const pictures = req => req.messages.filter(m=>m.role==="user" && Array.isArray(m.content))
    .flatMap(m=>m.content.filter(c=>c.type==="image_url").map(c=>c.image_url.url));
  await send(config,doc,sessionFor(doc),"Check the screenshots.",[doc,file],[upload,{kind:"file",id:file.id}]);
  assert.deepEqual(pictures(requests[0]),[upload.image_url,second.url]);
  assert.deepEqual(pictures(requests[1]),[upload.image_url,second.url,second.url]);
  assert.deepEqual(toolResults(requests[1].messages),[second.url]);
  const start = doc.html.lastIndexOf("<img");
  await send(config,doc,sessionFor(doc),"Describe this image.",[doc],[{
    kind:"range", id:doc.id, start, end:doc.html.length, digest:contentVersion(doc.html), text:"Figure",
  }]);
  assert.deepEqual(pictures(requests[2]),[second.url]);
  assert.ok(!JSON.stringify(requests[2]).includes(upload.image_url));
  const legacy = {...doc,html:'<img src="data:image/png;base64,'+png.toString("base64")+'">'};
  await send(config,legacy,sessionFor(legacy),"Read the old document.");
  assert.deepEqual(pictures(requests[3]),[upload.image_url]);
  await send(config,file,sessionFor(file),"Check the attached local image.",[file],[upload]);
  assert.match(toolResults(requests[5].messages).at(-1),/Read image file/);
  assert.equal(pictures(requests[5]).at(-1),upload.image_url);
  await send(config,file,sessionFor(file),"Check a missing image.",[file]);
  assert.match(toolResults(requests[7].messages).at(-1),/Unknown image in this file/);
  assert.ok(!pictures(requests[7]).includes(upload.image_url));
  assert.deepEqual(JSON.parse(toolResults(requests[8].messages).at(-1)).image_urls,[second.url]);
  for (const request of requests) assert.doesNotMatch(JSON.stringify(request),/data:image\/|xuye-image:|image_id/);
});
