import { randomUUID } from "node:crypto";
import http from "node:http";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-takeover-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { runAgent } = await import("../server/agent/run.mjs");
const { agentRoute } = await import("../server/agent/routes.mjs");
const { sessionStore, pausedRequest, agentHistory } = await import("../server/agent/history.mjs");
const { forkSession } = await import("../server/agent/branches.mjs");
const { messageQueue } = await import("../server/agent/queue.mjs");
const { contentVersion } = await import("../server/workspace/online-files.mjs");
const { generationRuns } = await import("../server/workspace/generation-log.mjs");
const { createWorkbook } = await import("../shared/workbook.mjs");
const { replayWorkbookEdit } = await import("../shared/workbook-review.mjs");
after(async () => {
  db.close();
  await fs.rm(directory, {recursive:true, force:true});
});

// Real HTTP model transport, Pi checkpoints, task directories and delivery routes.
// The stub creates four files in one turn, then updates a draft and an existing file.
function respond(res, tools) {
  const delta = tools ? {tool_calls:tools.map(([name,args],index) => ({
    index, id:"call_" + randomUUID(), type:"function",
    function:{name,arguments:JSON.stringify(args)},
  }))} : {content:"Done"};
  res.writeHead(200, {"content-type":"text/event-stream"});
  for (const [piece,reason] of [[{role:"assistant",...delta},null],[{},tools ? "tool_calls" : "stop"]])
    res.write("data: " + JSON.stringify({id:"test",model:"test",object:"chat.completion.chunk",
      choices:[{index:0,delta:piece,finish_reason:reason}]}) + "\n\n");
  res.end("data: [DONE]\n\n");
}

async function pauseAfterWrite(t) {
  const doc = {id:randomUUID(), type:"文档",title:"Source",html:"<p>Source</p>"};
  const session = {id:randomUUID(),sourceId:doc.id,messages:[],contextWindow:200000};
  const data = {doc, docs:[doc],session};
  const req = {mode:"chat",doc:doc.id,chatId:session.id,question:"Prepare files",refs:[],requestId:randomUUID()};
  const controller = new AbortController();
  const requests = [];
  let files;
  const server = http.createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages } = JSON.parse(body);
    requests.push(messages);
    switch (requests.length) {
      case 1: return respond(res,[
        ["write_online_doc",{parent_id:doc.id,title:"Notes",content:"<p>Draft</p>"}],
        ["write_online_html",{parent_id:doc.id,title:"Page",content:"<p>HTML</p>"}],
        ["write_online_canvas",{parent_id:doc.id,title:"Map",elements:[
          {id:"start",type:"rectangle",text:"Start",x:0,y:0,width:120,height:50} ]}],
        ["write_online_table",{parent_id:doc.id,title:"Report",operations:[
          {op:"set_cells",sheet:"Sheet1",cells:[{cell:"A1",value:42}]}]}],
      ]);
      case 2:
        files = messages.filter(m => m.role === "tool").map(m => JSON.parse(m.content));
        return respond(res,[
          ["edit_online_doc",{id:files[0].id,old_text:"Draft",new_text:"Updated"}],
          ["edit_online_doc",{id:doc.id,old_text:"Source",new_text:"Proposal"}],
        ]);
      case 3: return controller.abort();
      case 4:
        if (JSON.stringify(messages.at(-1)).includes("Inspect source")) return respond(res);
        return respond(res,[["edit_online_doc",{id:files[0].id,base_version:contentVersion("<p>Manual edit</p>"),
          old_text:"Manual edit",new_text:"New suggestion"}]]);
      default:
        if (messages.at(-1).role === "user" && JSON.stringify(messages.at(-1)).includes("Read revised files"))
          return respond(res,[
            ["read_online_doc",{id:files[0].id}],
            ["read_online_html",{id:files[1].id}],
            ["read_online_canvas",{id:files[2].id}],
            ["read_online_table",{id:files[3].id,sheet:"Sheet1",range:"A1"}],
          ]);
        return respond(res);
    }
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const provider = {name:"test",model:"test",secret:"local",base:"http://127.0.0.1:" + server.address().port + "/v1"};
  const published = [];
  const first = await runAgent(data,req,provider,{signal:AbortSignal.any([controller.signal,t.signal]),
    progress(event) { if (event.drafts) published.push(event.drafts); }});
  assert.equal(first.status,"paused");
  assert.equal(first.workspaceFiles,undefined);
  const identity = sessionStore(session);
  const history = () => agentHistory(doc.id,session.id).turns[0];
  const { draftAdmission } = history();
  assert.ok(draftAdmission);
  function finish(draftAction, extra = {}) {
    return agentRoute(new URL("http://localhost/api/agent"), { method:"POST",headers:{} }, {},data.docs,[session],
      {...req,resumeFrom:req.requestId,attemptId:randomUUID(),draftAction,draftAdmission,...extra});
  }
  return { data, identities: files.map(f => f.id), req, history, identity, requests, finish, provider, published };
}

test("draft previews resolve only a committed creation in the requested chat and turn", {timeout:15000}, async t => {
  const { data, identities, req, history, published, finish } = await pauseAfterWrite(t);
  const other = {...data.session, id:randomUUID()};
  const preview = (id, fields = {}) => agentRoute(new URL("http://localhost/api/agent/draft?" +
    new URLSearchParams({doc:data.doc.id, chatId:data.session.id, requestId:req.requestId, id, ...fields})),
    {method:"GET"}, {}, data.docs, [data.session,other]);
  // Intermediate manifests can arrive after each of the four separate writes.
  for (const drafts of published)
    assert.deepEqual(drafts.map(d => d.id),identities.slice(0,drafts.length));
  const complete = published.filter(drafts => drafts.length === 4);
  assert.equal(complete.length,2);
  assert.deepEqual(history().drafts,published.at(-1));
  assert.ok(published.flat().every(d => Object.keys(d).every(k => ["id","title","parent","type","revision"].includes(k))));
  assert.notEqual(complete[0][0].revision,complete[1][0].revision);
  assert.deepEqual(complete[0].slice(1),complete[1].slice(1));
  const notes = await preview(identities[0]);
  assert.equal(notes.html,"<p>Updated</p>");
  const book = await preview(identities[3]);
  assert.equal(book.workbook.sheets[0].cells.A1.value,42);
  assert.equal(book.workbookEdit,undefined);
  await assert.rejects(preview(identities[0],{chatId:other.id}),{status:404});
  await assert.rejects(preview(identities[0],{requestId:randomUUID()}),{status:404});
  await assert.rejects(preview(data.doc.id),{status:404});
  await finish("discard");
  assert.equal(history().drafts,undefined);
  await assert.rejects(preview(identities[0]),{status:404});
});

test("handoff delivers all four draft types once, keeps existing edits reviewable and uses the next manual save", {timeout:15000}, async t => {
  const { data, identities, req, history, identity, requests, finish, provider } = await pauseAfterWrite(t);
  const { doc, session } = data;
  await assert.rejects(finish("takeover",{draftAdmission:randomUUID()}),{status:409});
  await assert.rejects(finish("takeover",{resumeFrom:randomUUID()}),{status:409});
  assert.ok(pausedRequest(identity));
  const taking = finish("takeover");
  await assert.rejects(finish("discard"),{status:409,clientCode:"agent_busy"});
  const result = await taking;
  assert.equal(result.draftAction,"takeover");
  assert.equal(result.proposed,"<p>Proposal</p>");
  assert.equal(result.base,doc.html);
  assert.equal(doc.html,"<p>Source</p>");
  assert.deepEqual(result.written,identities);
  const [notes, page, canvas, report] = result.delivery.files;
  assert.equal(notes.html,"<p>Updated</p>");
  assert.equal(page.html,"<p>HTML</p>");
  assert.equal(canvas.drawing.elements[0].text,"Start");
  assert.equal(replayWorkbookEdit(createWorkbook(),report.workbookEdit).sheets[0].cells.A1.value,42);
  assert.equal(history().control,undefined);
  assert.equal(history().status,"done");
  assert.equal(pausedRequest(identity),undefined);
  assert.deepEqual(await fs.readdir(path.join(directory,"agent-work")),[]);
  assert.equal((await finish("takeover")).delivery.runId,result.delivery.runId);
  assert.equal((await finish(undefined)).delivery.runId,result.delivery.runId);
  await assert.rejects(finish("discard"),{status:409});
  assert.equal(generationRuns(doc.id).length,1);
  assert.equal(requests.length,3);
  session.conversationId = result.conversationId;
  session.messages.push({requestId:req.requestId,q:req.question,...result});
  const branch = await forkSession(session,0,"assistant");
  assert.ok(branch.messages[0].answerEntry);
  notes.html = "<p>Manual edit</p>";
  const follow = await runAgent({session,doc:notes,docs:[doc,notes]},{
    ...req,doc:notes.id,requestId:randomUUID(),question:"Revise the notes"
  },provider,{signal:t.signal});
  assert.equal(follow.base,notes.html);
  assert.equal(follow.proposed,"<p>New suggestion</p>");
  assert.equal(follow.workspaceFiles,undefined);
  assert.equal(requests.length,5);
  assert.ok(requests[3].some(m => JSON.stringify(m.content).includes("took over the created files")));

  // Even when the user asks from the initial file, the original chat sees
  // current versions of the other files, including manual edits to formulas and shapes.
  page.html = "<p>Manual HTML</p>";
  canvas.scene = [{...canvas.drawing.elements[0], text:"Manual diagram"}];
  delete canvas.drawing;
  report.workbook = replayWorkbookEdit(createWorkbook(),report.workbookEdit);
  report.workbook.sheets[0].cells.A1.value = 99;
  delete report.workbookEdit;
  await runAgent({session,doc,docs:[doc,notes,page,canvas,report]},{
    ...req,requestId:randomUUID(),question:"Read revised files"
  },provider,{signal:t.signal});
  const read = requests.at(-1).slice(-4).map(message => JSON.parse(message.content));
  assert.deepEqual(read.map(item => item.id),identities);
  assert.equal(read[0].content,notes.html);
  assert.equal(read[1].content,page.html);
  assert.equal(JSON.parse(read[2].content).elements[0].text,"Manual diagram");
  assert.equal(read[3].content_version,contentVersion(JSON.stringify(report.workbook)));
});

test("discard disposes of the paused work without consuming a queued question or publishing files", {timeout:15000}, async t => {
  const { data, req, history, identity, requests, finish, provider } = await pauseAfterWrite(t);
  const queued = { requestId:randomUUID(), question:"Next", refs:[], doc:data.doc.id };
  await messageQueue(identity,"add",queued);
  const result = await finish("discard");
  assert.equal(result.draftAction,"discard");
  assert.equal(result.delivery,undefined);
  assert.equal(result.proposed,undefined);
  assert.equal(generationRuns(data.doc.id).length,0);
  assert.equal(pausedRequest(identity),undefined);
  assert.deepEqual(await fs.readdir(path.join(directory,"agent-work")),[]);
  assert.equal((await finish("discard")).answerEntry,result.answerEntry);
  assert.equal(history().control,undefined);
  await assert.rejects(finish("takeover"),{status:409});
  assert.deepEqual(await messageQueue(identity),[queued]);
  assert.equal(requests.length,3);
  const follow = await runAgent(data,{...req,requestId:queued.requestId,question:"Inspect source",queued:true},
    provider,{signal:t.signal});
  assert.equal(follow.workspaceFiles,undefined);
  assert.equal(follow.proposed,null);
  assert.ok(requests[3].some(m => JSON.stringify(m.content).includes("discarded its changes")));
  assert.deepEqual(await messageQueue(identity),[]);
});

test("a conflicting file leaves the draft available for a later takeover", {timeout:15000}, async t => {
  const { data, identity, requests, finish } = await pauseAfterWrite(t);
  data.docs.push({id:randomUUID(),parent:data.doc.id,title:"Notes",type:"文档",html:"<p>Other</p>"});
  await assert.rejects(finish("takeover"),{status:409});
  assert.ok(pausedRequest(identity));
  data.docs.pop();
  assert.equal((await finish("takeover")).delivery.files.length,4);
  assert.equal(requests.length,3);
});
