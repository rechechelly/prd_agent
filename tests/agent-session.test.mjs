import { randomUUID } from "node:crypto";
import http from "node:http";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs/promises";
import { readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-agent-task-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { runAgent } = await import("../server/agent/run.mjs");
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

for (const resume of [true,false]) test(resume
  ? "resuming a paused request restores previously read files, edits and generated inputs"
  : "following a paused request opens a clean work directory with the latest referenced draft",
  {timeout:15000}, async t => {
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
        ["read_online_file",{id:other.id}],
        ["edit_online_file",{id:other.id,old_text:"old",new_text:"draft"}],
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
    assert.ok(path.isAbsolute(current.path));
    assert.equal(await fs.readFile(current.path,"utf8"),doc.html);
    const [read,edit] = requests[1].filter(m => m.role === "tool").slice(0,2).map(m => JSON.parse(m.content));
    draftPath = edit.path;
    assert.ok(path.isAbsolute(draftPath));
    assert.equal(read.path,draftPath);
    assert.equal(draftPath,await fs.realpath(path.join(work,stage,"online",other.id + ".html")));
    assert.equal(await fs.readFile(draftPath,"utf8"),"<p>draft</p>");
    await fs.unlink(draftPath);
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
      assert.ok(path.isAbsolute(reference.path));
      assert.notEqual(reference.path,draftPath);
    }
  });
