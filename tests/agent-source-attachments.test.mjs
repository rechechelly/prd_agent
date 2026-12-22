import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { after, test } from "node:test";
import { TEXT_ATTACHMENT_EXTENSIONS } from "../shared/pasted-text.mjs";

const directory = await mkdtemp(path.join(tmpdir(), "papersail-source-attachments-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});
const { uploadAttachment, textAttachment } = await import("../server/attachments/attachments.mjs");
const { prepareReferences } = await import("../server/agent/context.mjs");
const { runAgent } = await import("../server/agent/run.mjs");
const { forkSession } = await import("../server/agent/branches.mjs");
const { removeTranscript } = await import("../server/agent/queue.mjs");
const { sessionStore } = await import("../server/agent/history.mjs");

function upload(name, bytes, pasted = false) {
  const request = Readable.from([bytes]);
  request.headers = { "content-length": String(bytes.length) };
  return uploadAttachment(request, name, pasted);
}

test("a captured page offers a separate UI index without inlining extracted text or changing the original", async () => {
  const source = '<html><body><nav><a>余额充值</a></nav><button>立即兑换</button>' +
    '<script>' + '/*never-inline*/'.repeat(800) + '</script></body></html>';
  const bytes = Buffer.from(source);
  const ref = await upload("pasted-1.html", bytes, true);
  const file = "upload-" + ref.id + ".html";
  const index = "upload-" + ref.id + ".outline.txt";
  for (const historyOnly of [false, true]) {
    const files = {};
    const { list } = await prepareReferences([], [{ ...ref, historyOnly }], files);
    assert.equal(list[0].file, file);
    assert.equal(list[0].outline_file, index);
    assert.doesNotMatch(JSON.stringify(list), /余额充值|立即兑换|never-inline/);
    assert.match(files[index], /余额充值/);
    assert.match(files[index], /立即兑换/);
    assert.doesNotMatch(files[index], /never-inline/);
    assert.deepEqual(Buffer.from(files[file]()), bytes);
  }
});

test("text sources preserve original bytes and stay out of inline previews even below the reference budget", async () => {
  const source = "\uFEFF原文🍃,value\r\n" + "0001,name\r\n".repeat(900);
  const bytes = Buffer.from(source);
  for (const ext of [...TEXT_ATTACHMENT_EXTENSIONS, "csv", "tsv"]) {
    const table = ext === "csv" || ext === "tsv";
    const ref = await upload("pasted-1." + ext.toUpperCase(), bytes, table);
    assert.equal(ref.characters, source.length);
    assert.deepEqual(Buffer.from(textAttachment(ref.id)), bytes);
    const files = {};
    const { list, hasTableUpload } = await prepareReferences([], [ref, { ...ref, historyOnly:true }], files);
    const file = "upload-" + ref.id + "." + ext;
    assert.deepEqual(list, [{ title:ref.title, file, characters:source.length, ...(table && { originalFile:file }) }]);
    assert.equal(hasTableUpload, table);
    assert.deepEqual(Object.keys(files), [file]);
    assert.deepEqual(Buffer.from(files[file]()), bytes);
  }
  const first = await upload("pasted.txt", bytes);
  assert.notEqual((await upload("pasted.txt", bytes)).id, first.id);
  const table = await upload("regular.tsv", Buffer.from("\uFEFF名称\t编号\r\n", "utf16le"));
  assert.equal(textAttachment(table.id), "名称\t编号\r\n");
  await assert.rejects(upload("binary.txt", Buffer.from([0])), { status:422 });
  await assert.rejects(upload("invalid.html", Buffer.from([0xff])), { status:422 });
  await assert.rejects(upload("binary.exe", bytes, true), { status:415 });
});

// Script just the model stream. Pi itself compacts history, executes read and reopens the chat.
function respond(res, content, name, args) {
  const delta = { role:"assistant", content };
  if (name) delta.tool_calls = [{ index:0, id:randomUUID(), type:"function",
    function:{ name, arguments:JSON.stringify(args) } }];
  res.writeHead(200, { "content-type":"text/event-stream" });
  for (const [piece,reason] of [[delta,null],[{},name ? "tool_calls" : "stop"]])
    res.write("data: " + JSON.stringify({ id:"test", model:"test", object:"chat.completion.chunk",
      choices:[{ index:0, delta:piece, finish_reason:reason }] }) + "\n\n");
  res.end("data: [DONE]\n\n");
}

test("a 421k HTML attachment survives native compaction, a follow-up and a fork with the parent removed", {timeout:20000}, async t => {
  const html = "\uFEFF<!DOCTYPE html>\r\n<style>" + "/*never-inline*/".repeat(26320) + "</style>\r\n<div>仅假数据 45</div>\r\n";
  const ref = await upload("pasted-1.html", Buffer.from(html), true);
  const file = "upload-" + ref.id + ".html";
  const requests = [];
  const server = createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages } = JSON.parse(body);
    requests.push(messages);
    // Cross the history retention threshold with an unrelated assistant message.
    if (requests.length === 1) return respond(res, "padding ".repeat(2200), "compact_context", {});
    if (requests.length === 2) return respond(res, "Summary without any attachment names.");
    if (messages.at(-1).role === "tool") return respond(res, "Done.");
    const source = /upload-[a-f0-9]{64}\.html/.exec(JSON.stringify(messages[0]))?.[0];
    return respond(res, "", "read", { path:source ?? "missing", offset:3, limit:1 });
  });
  server.listen(0,"127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const provider = { name:"test", model:"test", secret:"local", base:"http://127.0.0.1:" + server.address().port + "/v1" };
  const doc = { id:randomUUID(), type:"交互 HTML", title:"Prototype", html:"<p>placeholder</p>" };
  const session = { id:randomUUID(), sourceId:doc.id, messages:[], contextWindow:32000 };
  async function run(chat, question, refs = []) {
    const requestId = randomUUID();
    const result = await runAgent({ doc, docs:[doc], session:chat },
      { requestId, question, doc:doc.id, mode:"chat", refs }, provider, { signal:t.signal });
    chat.conversationId = result.conversationId;
    chat.messages.push({ requestId, q:question, refsUsed:refs, ...result });
    assert.ok(JSON.stringify(requests.at(-1).at(-1)).includes("<div>仅假数据 45</div>"));
    return result;
  }
  const initial = await run(session, "Read just the relevant line", [ref]);
  assert.equal(initial.compactions, 1);
  assert.ok(JSON.stringify(requests[0].at(-1)).includes(file));
  assert.ok(!JSON.stringify(requests[2]).includes("Read just the relevant line"));
  assert.ok(JSON.stringify(requests[2][0]).includes(file));
  await run(session, "Read that line again");
  const fork = await forkSession(session, 0, "assistant");
  await removeTranscript(sessionStore(session));
  await run(fork, "Check once more");
  assert.ok(!JSON.stringify(requests).includes("never-inline"));
});
