import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-agent-task-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { runAgent, isSessionRunning } = await import("../server/agent/run.mjs");
const { sessionStore, pausedRequest, agentHistory } = await import("../server/agent/history.mjs");
const { forkSession } = await import("../server/agent/branches.mjs");
const { messageQueue, removeTranscript } = await import("../server/agent/queue.mjs");
const { contentVersion } = await import("../server/workspace/online-files.mjs");
const work = path.join(directory, "agent-work");
after(async () => {
  db.close();
  await fs.rm(directory, {recursive:true, force:true});
});

// Use the real durable harness, staging, snapshot receipts and checkpoint recovery.
// Only the model stream is scripted. Stop after the tool results have been committed.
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

function promptText(messages) {
  const {content} = messages.findLast(message => message.role === "user");
  return typeof content === "string" ? content : content[0].text;
}

for (const [action, title] of [
  ["resume", "resuming a paused request restores previously read files, edits and generated inputs"],
  ["follow", "following a paused request opens a clean work directory with the latest referenced draft"],
  ["delete", "deleting a paused chat clears its task directory and queue but preserves its fork"],
]) test(title, {timeout:15000}, async t => {
    const resume = action === "resume";
    const doc = {id:randomUUID(),type:"文档",title:"Current",html:"<p>current</p>"};
    const other = {id:randomUUID(),type:"交互 HTML",title:"Reference",html:"<p>old</p>"};
    const data = {doc,docs:[doc,other],session:{id:randomUUID(),sourceId:doc.id,messages:[],contextWindow:200000}};
    const req = {mode:"chat",doc:doc.id,question:"Update",refs:[],requestId:randomUUID()};
    const controller = new AbortController();
    const requests = [];
    let draftPath, reference;
    const server = http.createServer(async (req,res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push(JSON.parse(body).messages);
      if (requests.length === 1) return respond(res,[
        ["read_online_html",{id:other.id}],
        ["edit_online_html",{id:other.id,old_text:"old",new_text:"draft"}],
        ["write",{path:"scratch.csv",content:"A,B\n1,2"}],
      ]);
      if (requests.length === 2) return controller.abort();
      if (requests.length === 3) {
        if (!resume) [reference] = JSON.parse(/^References: (.*)$/m.exec(promptText(requests.at(-1)))[1]);
        return respond(res,[
          ["read",{path:resume ? draftPath : reference.path}],
          ...(resume ? [["read",{path:"scratch.csv"}]] : []),
        ]);
      }
      respond(res);
    });
    await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const provider = {name:"test",model:"test",secret:"local",base:"http://127.0.0.1:" + server.address().port + "/v1"};
    const first = await runAgent(data,req,provider,{signal:AbortSignal.any([controller.signal,t.signal])});
    assert.equal(first.status,"paused");
    const [stage] = await fs.readdir(work);
    assert.equal(await fs.readFile(path.join(work,stage,"work","scratch.csv"),"utf8"),"A,B\n1,2");
    const current = JSON.parse(/^Current online file: (.*)$/m.exec(promptText(requests[0]))[1]);
    const cwd = path.join(work, stage, "work");
    assert.equal(current.path, "../online/" + doc.id + ".html");
    assert.equal(await fs.readFile(path.resolve(cwd, current.path),"utf8"),doc.html);
    const [read,edit] = requests[1].filter(m => m.role === "tool").slice(0,2).map(m => JSON.parse(m.content));
    draftPath = edit.path;
    assert.equal(draftPath,"../online/" + other.id + ".html");
    assert.equal(read.path,draftPath);
    assert.equal(await fs.readFile(path.resolve(cwd,draftPath),"utf8"),"<p>draft</p>");
    if (action === "delete") {
      const store = sessionStore(data.session);
      await messageQueue(store, "add", { requestId: randomUUID(), question: "Later" });
      const bookmark = pausedRequest(store);
      assert.equal(bookmark.stage, stage);
      const [turn] = agentHistory(doc.id, data.session.id).turns;
      const branch = await forkSession(data.session, -1, "user", turn.entry, doc.id);
      const branchStore = sessionStore(branch);
      assert.deepEqual(await messageQueue(branchStore), []);
      assert.equal(pausedRequest(branchStore), undefined);
      const otherStage = await fs.mkdtemp(path.join(work, "run-"));
      await fs.writeFile(path.join(otherStage, bookmark.snapshot), "keep");
      await removeTranscript(store);
      assert.equal(existsSync(store), false);
      assert.deepEqual(await messageQueue(store), []);
      assert.equal(existsSync(path.join(work, stage)), false);
      assert.ok(existsSync(branchStore));
      assert.equal(agentHistory(doc.id, branch.id).turns[0].q, req.question);
      assert.equal(await fs.readFile(path.join(otherStage, bookmark.snapshot), "utf8"), "keep");
      return;
    }
    await fs.unlink(path.resolve(cwd,draftPath));
    const next = {...req, requestId:resume ? req.requestId : randomUUID(), resumeFrom:req.requestId,
      attemptId:randomUUID(), question:"Check",refs:[{kind:"file",id:other.id}]};
    let observed;
    const result = await runAgent(data,next,provider,{signal:t.signal,progress(event) {
      if (!event.canPause) return;
      const stages = readdirSync(work);
      observed = {stages, files:readdirSync(path.join(work,stages[0],"work"))};
    }});
    const {stages,files} = observed;
    assert.equal(stages.length,1);
    assert.equal(stages[0] === stage,resume);
    assert.equal(files.includes("scratch.csv"),resume);
    assert.deepEqual(await fs.readdir(work),[]);
    assert.equal(result.workspaceChanges[0].html,"<p>draft</p>");
    assert.equal(other.html,"<p>old</p>");
    const messages = requests.at(-1);
    assert.ok(messages.some(m => m.role === "tool" && m.content === "<p>draft</p>"));
    if (!resume) {
      assert.equal(reference.content,"<p>draft</p>");
      assert.equal(reference.content_version,contentVersion(reference.content));
      assert.equal(reference.path,draftPath);
    }
  });

test("a queued request cannot recreate the transcript or cache after deletion", async () => {
  const { agentRoute } = await import("../server/agent/routes.mjs");
  const { saveProvider } = await import("../server/models/providers.mjs");
  const { replaceWorkspace, invalidateWorkspace } = await import("../server/workspace/state.mjs");
  saveProvider({ name: "test", apiKey: "local", base: "http://127.0.0.1:1/v1", models: ["test"] });
  const doc = { id: randomUUID(), type: "文档", title: "Keep", html: "<p>keep</p>" };
  const session = { id: randomUUID(), sourceId: doc.id, messages: [] };
  const state = { docs: [doc], folders: [], chats: [session] };
  replaceWorkspace(1, state);
  invalidateWorkspace();
  const store = sessionStore(session), requestId = randomUUID();
  const cache = path.join(directory, "agent-online", createHash("sha256").update(store).digest("hex"));
  await messageQueue(store, "add", { doc: doc.id, question: "Queued", refs: [], requestId });
  const pending = agentRoute(new URL("http://localhost/api/agent"), { method: "POST", headers: {} }, {},
    state.docs, state.chats, { mode: "chat", doc: doc.id, chatId: session.id, queued: true, requestId });
  const rejected = assert.rejects(pending, { status: 409 });
  assert.equal(isSessionRunning(session), false);
  replaceWorkspace(2, { ...state, chats: [] });
  invalidateWorkspace();
  await removeTranscript(store);
  await rejected;
  assert.equal(existsSync(store), false);
  assert.equal(existsSync(cache), false);
});

test("forks inherit the selected turn's file version and stay independent after the parent is deleted", {timeout:15000}, async t => {
  const { sessionCache } = await import("../server/runtime/session-online.mjs");
  const doc = {id:randomUUID(), type:"文档", title:"Original", html:"<p>original</p>"};
  const currentPath = "../online/" + doc.id + ".html";
  const source = { id: randomUUID(), sourceId: doc.id, messages: [], contextWindow: 200000 };
  const provider = { name:"test", model:"test", secret:"local" };
  const requests = [];
  const version = word => contentVersion("<p>" + word + "</p>");
  const server = http.createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages } = JSON.parse(body);
    if (messages.at(-1).role === "tool") return respond(res);
    const text = promptText(messages);
    const meta = JSON.parse(/^Current online file: (.*)$/m.exec(text)[1]);
    requests.push(meta);
    const question = text.split("User: ").at(-1);
    if (question === "inspect") return respond(res,[["read",{path:currentPath}]]);
    const from = question === "branch" ? "draft" : "original";
    respond(res,[["edit_online_doc",{id:doc.id,base_version:version(from),old_text:from,new_text:question}]]);
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  provider.base = "http://127.0.0.1:" + server.address().port + "/v1";
  async function run(session,question) {
    const requestId = randomUUID();
    const result = await runAgent({doc,docs:[doc],session},
      { requestId, question, doc:doc.id, mode:"chat", refs:[] },provider,{signal:t.signal});
    session.conversationId = result.conversationId;
    session.messages.push({requestId, q:question, ...result});
    return result;
  }
  const first = await run(source,"draft");
  assert.equal(first.proposed,"<p>draft</p>");
  await run(source,"later");
  const user = await forkSession(source,0,"user");
  const branch = await forkSession(source,0,"assistant");
  const sibling = await forkSession(source,0,"assistant");
  assert.equal(branch.messages[0].proposed,undefined);
  assert.ok(existsSync(path.join(sessionCache(sessionStore(branch)), ".turns", version("draft"))));
  assert.ok(!existsSync(path.join(sessionCache(sessionStore(branch)), ".turns", version("later"))));
  await removeTranscript(sessionStore(source));
  await run(user,"inspect");
  assert.equal(requests.at(-1).content_version,version("original"));
  const change = await run(branch,"branch");
  assert.equal(requests.at(-1).content_version,version("draft"));
  assert.equal(change.base,doc.html);
  assert.equal(change.proposed,"<p>branch</p>");
  const nested = await forkSession(branch,1,"assistant");
  await removeTranscript(sessionStore(branch));
  const inspect = await run(nested,"inspect");
  assert.equal(inspect.proposed,null);
  assert.equal(requests.at(-1).content_version,version("branch"));
  await run(sibling,"inspect");
  assert.equal(requests.at(-1).content_version,version("draft"));
  doc.html = "<p>newer</p>";
  await run(sibling,"inspect");
  assert.equal(requests.at(-1).content_version,version("newer"));
  assert.ok(requests.every(meta => meta.path === currentPath));
});

test("forked canvas references and restored secondary files agree across a pause", {timeout:15000}, async t => {
  const doc = {id:randomUUID(), type:"文档", title:"Doc", html:"<p>Doc</p>"};
  const page = {id:randomUUID(), type:"交互 HTML", title:"Page", html:"<p>saved</p>"};
  const board = {id:randomUUID(), type:"画布", title:"Diagram", scene:[]};
  const docs = [doc, page, board];
  const source = {id:randomUUID(), sourceId:doc.id, messages:[], contextWindow:200000};
  const controller = new AbortController();
  const requests = [];
  const server = http.createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const {messages} = JSON.parse(body);
    requests.push(messages);
    switch (requests.length) {
      case 1: return respond(res,[
        ["edit_online_canvas",{id:board.id,elements:[{id:"start", type:"rectangle", text:"Draft box", x:0,y:0,width:150,height:70}]}],
        ["edit_online_html",{id:page.id,old_text:"saved",new_text:"draft"}],
      ]);
      case 3: return respond(res,[["edit_online_html",{id:page.id,old_text:"draft",new_text:"saved"}]]);
      case 4: return controller.abort();
      case 5: return respond(res,[
        ["read",{path:"../online/" + page.id + ".html"}],
        ["read",{path:"../online/" + board.id + ".canvas.json"}],
      ]);
      default: return respond(res);
    }
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const provider = {name:"test",model:"test",secret:"local",base:"http://127.0.0.1:" + server.address().port + "/v1"};
  const req = {mode:"chat",doc:doc.id,question:"Draft",refs:[],requestId:randomUUID()};
  const result = await runAgent({doc, docs,session:source},req,provider,{signal:t.signal});
  source.messages.push({requestId:req.requestId,q:req.question,...result});
  source.conversationId = result.conversationId;
  const session = await forkSession(source,0,"assistant");
  const follow = {...req,question:"Revert",refs:[{kind:"file",id:board.id}],requestId:randomUUID()};
  const paused = await runAgent({doc,docs,session},follow,provider,{signal:AbortSignal.any([controller.signal,t.signal])});
  assert.equal(paused.status,"paused");
  const [reference] = JSON.parse(/^References: (.*)$/m.exec(promptText(requests[2]))[1]);
  assert.match(reference.content,/Draft box/);
  await removeTranscript(sessionStore(source));
  const resumed = await runAgent({doc,docs,session},{...follow,resumeFrom:follow.requestId,attemptId:randomUUID()},provider,{signal:t.signal});
  const toolResults = requests.at(-1).filter(m => m.role === "tool").slice(-2).map(m => m.content);
  assert.equal(toolResults[0],page.html);
  assert.equal(contentVersion(toolResults[1]),reference.content_version);
  assert.match(toolResults[1],/Draft box/);
  assert.equal(resumed.workspaceChanges,undefined);
});

async function pasteSource() {
  const { Readable } = await import("node:stream");
  const { uploadAttachment } = await import("../server/attachments/attachments.mjs");
  const source = Buffer.from("<html>\r\n" + "<p>private payload</p>\n".repeat(18000) + "end-of-source</html>");
  const request = Readable.from([source]);
  request.headers = { "content-length": String(source.length) };
  return uploadAttachment(request, "pasted-1.html");
}

test("pasted HTML survives pause, follow-up, fork and deletion of the source session", {timeout:15000}, async t => {
  const { releaseSources } = await import("../server/agent/upload-lifecycle.mjs");
  const { attachment } = await import("../server/attachments/attachments.mjs");
  const { userInput } = await import("../server/agent/history.mjs");
  const doc = { id: randomUUID(), type: "交互 HTML", title: "Target", html: "<p>target</p>" };
  const session = { id: randomUUID(), sourceId: doc.id, messages: [] };
  const ref = await pasteSource(), filename = "upload-" + ref.id + ".html";
  const controller = new AbortController();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages } = JSON.parse(body);
    requests.push(messages);
    if (requests.length === 2) return controller.abort();
    if (messages.at(-1).role === "tool") return respond(res);
    respond(res, [["read", { path: filename, offset: 18002, limit: 1 }]]);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const provider = { name:"test", model:"test", secret:"local", base:"http://127.0.0.1:" + server.address().port + "/v1" };
  const req = { mode:"chat", doc:doc.id, question:"Inspect", refs:[ref], requestId:randomUUID() };
  const data = { session, doc, docs:[doc] };
  const paused = await runAgent(data,req,provider,{signal:AbortSignal.any([controller.signal,t.signal])});
  assert.equal(paused.status, "paused");
  assert.deepEqual(userInput(promptText(requests[0])).refsUsed, [ref]);
  const follow = {...req, requestId:randomUUID(), resumeFrom:req.requestId, question:"Inspect again", refs:[]};
  const answer = await runAgent(data,follow,provider,{signal:t.signal});
  assert.deepEqual(answer.carriedUploads, [ref]);
  session.conversationId = answer.conversationId;
  session.messages.push({ q:follow.question, requestId:follow.requestId, refsUsed:[], ...answer });
  const fork = await forkSession(session,0,"user");
  assert.deepEqual(fork.messages[0].carriedUploads, [ref]);
  releaseSources([session], [fork]);
  await removeTranscript(sessionStore(session));
  const inspect = { ...req, requestId:randomUUID(), refs:[] };
  await runAgent({...data,session:fork},inspect,provider,{signal:t.signal});
  assert.equal(requests.length,6);
  for (let i = 0; i < requests.length; i += 2) {
    const text = promptText(requests[i]);
    assert.doesNotMatch(text, /private payload/);
    const refs = JSON.parse(/^References: (.*)$/m.exec(text)[1]);
    assert.deepEqual(refs.map(r => [r.file, !!r.historyOnly]), [[filename,i > 0]]);
    assert.match(requests[i + 1].at(-1).content, /end-of-source/);
  }
  releaseSources([fork], []);
  await removeTranscript(sessionStore(fork));
  assert.throws(() => attachment(ref.id), {status:404});
});

test("source cleanup keeps queued, failed and unsent copies until their owning session is removed", async () => {
  const { agentRoute } = await import("../server/agent/routes.mjs");
  const { discardUpload, releaseSources, trackUpload } = await import("../server/agent/upload-lifecycle.mjs");
  const { attachment } = await import("../server/attachments/attachments.mjs");
  const ref = await pasteSource(), draft = await pasteSource(), failed = await pasteSource();
  assert.notEqual(ref.id, draft.id);
  const doc = { id: randomUUID(), type:"文档", title:"Target", html:"" };
  const session = { id:randomUUID(), sourceId:doc.id, messages:[] };
  const other = { id:randomUUID(), sourceId:doc.id, messages:[], failedAttempts:[{refsUsed:[failed]}] };
  const removed = { id:randomUUID(), sourceId:doc.id, messages:[{refsUsed:[ref,failed]}] };
  const editing = {id:randomUUID(), sourceId:doc.id, messages:[]};
  const cancelled = await pasteSource();
  trackUpload(session.id, ref);
  trackUpload(editing.id, draft);
  trackUpload(editing.id, cancelled);
  discardUpload(session.id, draft.id, []);
  discardUpload(editing.id, cancelled.id, []);
  assert.throws(() => attachment(cancelled.id), {status:404});
  await agentRoute(new URL("http://localhost/api/agent/queue"), {method:"POST"}, {}, [doc], [session],
    { action:"add", requestId:randomUUID(), doc:doc.id, chatId:session.id, question:"Queued", refs:[ref] });
  discardUpload(session.id, ref.id, []);
  releaseSources([removed], [session,other]);
  assert.equal(attachment(ref.id).characters, ref.characters);
  assert.equal(attachment(failed.id).characters, failed.characters);
  releaseSources([session,other], []);
  await removeTranscript(sessionStore(session));
  for (const {id} of [ref,failed]) assert.throws(() => attachment(id), {status:404});
  assert.equal(attachment(draft.id).characters, draft.characters);
  releaseSources([editing], []);
  assert.throws(() => attachment(draft.id), {status:404});
});

test("HTML draft status is temporary and does not block further local work", {timeout:20000}, async t => {
  const doc = {id:randomUUID(), type:"交互 HTML", title:"Prototype", html:"<main>Before</main>"};
  const session = {id:randomUUID(),sourceId:doc.id,messages:[]};
  const requests = [];
  const server = http.createServer(async (req,res) => {
    let body = "";
    for await (const part of req) body += part;
    requests.push(JSON.parse(body).messages);
    if (requests.length <= 6) return respond(res,[["read",{path:"../online/" + doc.id + ".html"}]]);
    if (requests.length === 7) return respond(res,[["edit_online_html",{id:doc.id,old_text:"Before",new_text:"After"}]]);
    respond(res);
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const provider = {name:"test",model:"test",secret:"local",base:"http://127.0.0.1:" + server.address().port + "/v1"};
  const req = {mode:"chat",doc:doc.id,question:"Update this page",refs:[],requestId:randomUUID()};
  const result = await runAgent({doc,docs:[doc],session},req,provider,{signal:t.signal});
  assert.equal(result.proposed,"<main>After</main>");
  assert.equal(requests.length,8);
  assert.equal(requests.filter(messages => JSON.stringify(messages).includes("Workspace status: no online draft")).length,1);
  assert.deepEqual(requests.at(-1).filter(m => m.role === "tool").slice(0,6).map(m => m.content),Array(6).fill(doc.html));
});

test("Pi validates all sixteen typed tools and returns a single up-to-date draft of each file", {timeout:15000}, async t => {
  const doc = {id:randomUUID(),type:"文档",title:"Root",html:"<p>Original</p>"};
  const session = {id:randomUUID(),sourceId:doc.id,messages:[],contextWindow:200000};
  const results = [];
  const server = http.createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const {messages} = JSON.parse(body);
    if (!results.length && messages.at(-1).role === "user") return respond(res, [
      ["write_online_doc", {parent_id:null,title:"Requirements",content:"<h1>Report</h1>",
        operations:[{op:"create_table",headers:["Unit price","Total"],rows:[["4",""]]}]}],
      ["write_online_table", {parent_id:null,title:"Revenue",operations:[
        {op:"set_cells",sheet:"Sheet1",cells:[{cell:"B2",value:106}]}]}],
      ["write_online_canvas", {parent_id:null,title:"Flow",elements:[{id:"start",type:"rectangle",text:"Start"}]}],
      ["write_online_html", {parent_id:null,title:"Dashboard.html",content:"<main>Draft</main>"}],
    ]);
    const receipts = messages.filter(m => m.role === "tool").slice(-4).map(m => {
      try {return JSON.parse(m.content);} catch {return {error:m.content};}
    });
    results.push(receipts);
    if (results.length > 3 || receipts.length !== 4 || !receipts.every(r => r.id)) return respond(res);
    const [document,book,canvas,page] = results[0];
    if (results.length === 2) return respond(res, [
      ["read_online_doc", {id:document.id,table:"T1",range:"B2"}],
      ["read_online_table", {id:book.id,sheet:"Sheet1",range:"C2"}],
      ["read_online_canvas", {id:canvas.id}],
      ["read_online_html", {id:page.id}],
    ]);
    if (results.length === 3) return respond(res, [
      ["grep_online_doc", {id:document.id,patterns:["Report","Unit price"]}],
      ["grep_online_table", {id:book.id,sheet:"Sheet1",patterns:["=B2/1.06"]}],
      ["grep_online_canvas", {id:canvas.id,patterns:["Start","End"]}],
      ["grep_online_html", {id:page.id,patterns:["Revenue","Draft"]}],
    ]);
    respond(res, [
      ["edit_online_doc", {id:document.id,base_version:document.content_version,operations:[
        {op:"set_cells",table:"T1",cells:[{cell:"B2",formula:"=A2*3"}]}]}],
      ["edit_online_table", {id:book.id,base_version:book.content_version,operations:[
        {op:"fill_range",sheet:"Sheet1",range:"C2:C2",formula:"=B2/1.06"}]}],
      ["edit_online_canvas", {id:canvas.id,elements:[
        {id:"end",type:"ellipse",text:"End"},{id:"link",type:"arrow",from:"start",to:"end"}]}],
      ["edit_online_html", {id:page.id,base_version:page.content_version,old_text:"Draft",new_text:"Revenue"}],
    ]);
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const provider = {name:"test",model:"test",secret:"local",base:"http://127.0.0.1:"+server.address().port+"/v1"};
  const result = await runAgent({doc,docs:[doc],session}, {requestId:randomUUID(),question:"Prepare the reports",refs:[]}, provider, {signal:t.signal});
  assert.equal(result.toolCalls.length,16, JSON.stringify(results).slice(-1000));
  assert.ok(result.toolCalls.every(c => c.status === "done"),JSON.stringify(result.toolCalls));
  assert.equal(result.workspaceFiles.length,4);
  const page = result.workspaceFiles.find(f=>f.title==="Dashboard.html");
  assert.equal(page.type,"交互 HTML");
  assert.equal(page.html,"<main>Revenue</main>");
  const created = results[0][3], edited = results[1][3];
  assert.equal(edited.id,created.id);
  assert.equal(edited.path,created.path);
  assert.equal(edited.content_version,contentVersion(page.html));
  assert.notEqual(edited.content_version,created.content_version);
  assert.equal(results[1][1].sample[0].value,100);
  const [, changes, reads, searches] = results;
  assert.equal(reads[0].cells[0].value,12);
  assert.equal(reads[1].cells[0].value,100);
  assert.equal(reads[3].content,page.html);
  assert.deepEqual(searches.map(r=>r.content_version),changes.map(r=>r.content_version));
  assert.deepEqual(searches.map(r=>r.results.map(term=>term.count>0)),[[true,true],[true],[true,true],[true,false]]);
  assert.equal(searches[0].results[1].matches[0].address,"A1");
  assert.equal(searches[1].results[0].matches[0].value,changes[1].sample[0].value);
  assert.equal(searches[2].results[1].matches[0].text,"End");
  assert.equal(searches[3].results[0].matches[0].content,"Revenue");
  assert.equal(result.workspaceFiles.find(f=>f.title==="Flow").drawing.elements.length,3);
  assert.match(result.workspaceFiles.find(f=>f.title==="Requirements").html,/A2\*3/);
});

test("Pi edits all four file types directly from grep hits with no intervening reads", {timeout:15000}, async t => {
  const doc = {id:randomUUID(),type:"文档",title:"说明",html:"<p>报价待定</p>"};
  const embedded = {id:randomUUID(),type:"文档",title:"用量",
    html:'<table><tr><td>3</td><td data-formula="=A1*125">1</td></tr></table>'};
  const page = {id:randomUUID(),type:"交互 HTML",title:"原型",html:"<button>报价待定</button>"};
  const book = {id:randomUUID(),type:"表格",title:"价格",workbook:{sheets:[
    {id:"sales",name:"明细",cells:{A1:{value:3},B1:{formula:"=A1*125"}}},
  ]}};
  const board = {id:randomUUID(),type:"画布",title:"流程",scene:[
    {id:"price",type:"rectangle",x:10,y:20,width:80,height:40},
    {id:"caption",type:"text",text:"报价待定",containerId:"price"},
  ]};
  const docs = [doc,page,embedded,book,board];
  const session = {id:randomUUID(),sourceId:doc.id,messages:[],contextWindow:200000};
  const types = ["doc","html","doc","table","canvas"];
  const terms = ["报价待定","报价待定","*125","*125","待定"];
  let round = 0, hits;
  const server = http.createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (++round === 1) return respond(res, docs.map(({id},i) =>
      ["grep_online_"+types[i], {id,pattern:terms[i],literal:true}]));
    if (round !== 2) return respond(res);
    const calls = JSON.parse(body).messages.filter(m => m.role === "tool");
    const replies = calls.map(m => { try {return JSON.parse(m.content);} catch {return {};} });
    hits = replies.map(r => r.results?.[0].matches[0]);
    if (hits.length !== docs.length || !hits.every(Boolean)) return respond(res);
    return respond(res, replies.map(({id,content_version:base_version},i) => {
      const {content,value,sheet,table,address,id:elementId,type,text} = hits[i];
      const change = address ? {operations:[{
        op:"set_cells", ...(table ? {table} : {sheet}), cells:[{cell:address,value:value+1}],
      }]} : elementId ? {elements:[{id:elementId,type,text:text.replace("待定","确认")}]} :
        {old_text:content,new_text:"报价确认"};
      return ["edit_online_"+types[i],{id,base_version,...change}];
    }));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const provider = {name:"test",model:"test",secret:"local",base:"http://127.0.0.1:"+server.address().port+"/v1"};
  const result = await runAgent({doc,docs,session}, {requestId:randomUUID(),question:"Update quotes",refs:[]}, provider, {signal:t.signal});
  assert.deepEqual(result.toolCalls.map(c=>c.name), ["grep","edit"].flatMap(op=>types.map(type=>op+"_online_"+type)));
  assert.ok(result.toolCalls.every(c=>c.status==="done"),JSON.stringify(result.toolCalls).slice(-1800));
  assert.deepEqual(hits.map(h=>h.content ?? h.text), ["报价待定","报价待定","=A1*125","=A1*125","报价待定"]);
  assert.equal(hits[0].anchor,"B1");
  assert.equal(hits[2].table,"T1");
  assert.equal(hits[3].sheet,"sales");
  assert.deepEqual(hits.slice(2,4).map(h=>h.value), [375,375]);
  assert.equal(hits[4].id,"price");
  assert.equal(hits[4].x,10);
  const change = node => result.workspaceChanges.find(entry=>entry.id===node.id);
  assert.equal(change(page).html,"<button>报价确认</button>");
  assert.match(change(embedded).html,/>376</);
  assert.equal(change(board).drawing.elements[0].text,"报价确认");
});
