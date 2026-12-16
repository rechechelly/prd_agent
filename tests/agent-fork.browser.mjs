import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

function reply(res, call) {
  const delta = call ? { tool_calls: [{ index: 0, id: "call_" + randomUUID(), type: "function",
    function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: "已核验" };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const [part, reason] of [[{role:"assistant", ...delta}, null], [{}, call ? "tool_calls" : "stop"]])
    res.write("data: " + JSON.stringify({ id:"test", model:"test", object:"chat.completion.chunk",
      choices:[{ index:0, delta:part, finish_reason:reason }] }) + "\n\n");
  res.end("data: [DONE]\n\n");
}

test("待采纳的回复创建分支，删除父会话前后 Bash 均可读取分支快照", {timeout:40000}, async t => {
  const doc = {id:randomUUID(), title:"测试", type:"文档", html:"<p>文档保留</p>"};
  const events = [];
  const provider = createServer(async (req,res) => {
    let body = "";
    for await (const part of req) body += part;
    const {messages} = JSON.parse(body);
    if (messages.at(-1).role === "tool") {
      events.at(-1).result = messages.at(-1).content;
      return reply(res);
    }
    const {content} = messages.findLast(m => m.role === "user");
    const text = typeof content === "string" ? content : content[0].text;
    events.push(JSON.parse(text.match(/^Current online file: (.*)$/m)[1]));
    if (events.length === 1)
      return reply(res,{name:"edit_online_file",args:{id:doc.id,old_text:"文档保留",new_text:"测试改动"}});
    reply(res,{name:"bash",args:{command:"mkdir -p sub; cd sub || echo blocked; cat " + events[0].path}});
  });
  provider.listen(0,"127.0.0.1");
  await once(provider,"listening");
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  const page = await savedWorkspace(t, await launchBrowser(t), doc);
  const saved = await page.request.post("/api/providers/save", {data:{
    name:"fixture",base:"http://127.0.0.1:" + provider.address().port + "/v1",apiKey:"qa",models:["mock"],
  }});
  assert.ok(saved.ok());
  await page.reload();
  const buttons = page.locator("#conversation .replyActions .forkMessage");
  async function send(question, index) {
    await page.locator("#question .ProseMirror").fill(question);
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/api/agent") && r.request().postDataJSON()?.mode === "chat"),
      page.locator("#askForm .send").click(),
    ]);
    assert.ok(response.ok());
    await buttons.nth(index).waitFor({timeout:10000});
    return response.request().postDataJSON().chatId;
  }
  const parent = await send("Test-A", 0);
  const edited = JSON.parse(events[0].result);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/api/agent/fork")),
    buttons.first().click(),
  ]);
  assert.ok(response.ok());
  const {branch} = await response.json();
  assert.notEqual(parent,branch.id);
  assert.equal(branch.messages[0].proposed,undefined);
  await page.locator("#chatTabs .current").filter({hasText:"分支"}).waitFor();
  assert.equal(await send("Test-B", 1), branch.id);
  await page.locator("#chatHistory").click();
  await page.locator("#historyList div").filter({hasText:"Test-A",hasNotText:"分支"}).locator("button").last().click();
  const [removed] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/api/workspace") && r.request().method() === "POST"),
    page.locator("#modal #submit").click(),
  ]);
  assert.ok(removed.ok());
  assert.equal(await send("Test-C", 2), branch.id);
  assert.equal(events.length, 3);
  for (const event of events.slice(1)) {
    assert.equal(event.content_version, edited.content_version);
    assert.equal(event.path, edited.path);
    assert.match(event.result, /blocked/);
    assert.match(event.result, /测试改动/);
  }
});
