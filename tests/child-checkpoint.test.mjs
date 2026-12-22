import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const directory = await mkdtemp(path.join(tmpdir(), "papersail-child-checkpoint-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { pausedRequest, sessionStore } = await import("../server/agent/history.mjs");
const { readDraft, workspaceCheckpoints } = await import("../server/agent/workspace-checkpoint.mjs");
const { runAgent } = await import("../server/agent/run.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

test("root progress and other tools cannot publish a staged child write", async () => {
  const entries = [], published = [];
  const work = workspaceCheckpoints(directory, {}, () => ({ entries, changes: [] }),
    files => published.push(files.map(file => file.id)));
  work.bind(randomUUID(), 1);
  const stage = (conversationId, taskId, name = "write_online_doc") =>
    work.resultHook.handlers.afterTool({ name }, {}, { conversationId, taskId });
  entries.push({ id: "first", title: "First", type: "文档", html: "<p>1</p>" });
  assert.equal(await stage(1, 10, "bash"), undefined);
  assert.ok((await stage(2, 11)).details.workspaceCheckpoint);
  work.committed([]);
  work.committed();
  work.committedForTask(10);
  assert.deepEqual(published, []);
  work.committedForTask(11);
  work.committedForTask(11);
  assert.deepEqual(published, [["first"]]);
  entries.push({ id: "second", title: "Second", type: "文档", html: "<p>2</p>" });
  await stage(3, 12);
  work.committedForTask(12, false);
  work.committedForTask(12);
  work.committed();
  assert.deepEqual(published, [["first"]]);
});

test("pausing before a child answers retains its committed file for preview and resume", { timeout: 15000 }, async t => {
  const doc = { id: randomUUID(), type: "文档", title: "Source", html: "<p>source</p>" };
  const session = { id: randomUUID(), sourceId: doc.id, messages: [], contextWindow: 200000 };
  const data = { doc, docs: [doc], session };
  const request = { mode: "chat", doc: doc.id, question: "Prepare a report", refs: [], requestId: randomUUID() };
  const pause = new AbortController(), published = [];
  let round = 0, childId, missingVersion, latest;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { messages } = JSON.parse(raw);
    const reply = (...calls) => {
      const delta = calls.length ? { tool_calls: calls.map(([name, args], index) => ({
        index, id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
      })) } : { content: "Done" };
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const [piece, finish_reason] of [[{ role: "assistant", ...delta }, null], [{}, calls.length ? "tool_calls" : "stop"]])
        res.write("data: " + JSON.stringify({ id: "test", model: "test", object: "chat.completion.chunk",
          choices: [{ index: 0, delta: piece, finish_reason }] }) + "\n\n");
      res.end("data: [DONE]\n\n");
    };
    switch (++round) {
      case 1: return reply(
        ["write_online_doc", { parent_id: null, title: "Parent", content: "<p>parent</p>" }],
        ["subagent", { tasks: [{ task: "Write an appendix" }] }],
      );
      case 2: return reply(["write_online_doc", { parent_id: null, title: "Child", content: "<p>draft</p>" }]);
      // The child has seen its tool receipt but the parent has no delegation result yet.
      case 3:
        childId = JSON.parse(messages.at(-1).content).id;
        return pause.abort();
      case 4: return reply(["edit_online_doc", { id: childId, old_text: "draft", new_text: "resumed" }]);
      case 5:
        missingVersion = messages.at(-1).content;
        return reply(["read_online_file", { id: childId }]);
      case 6:
        latest = JSON.parse(messages.at(-1).content);
        return reply(["edit_online_doc", {
          id: childId, base_version: latest.content_version, old_text: "draft", new_text: "resumed",
        }]);
      default: return reply();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const provider = { name: "test", model: "test", secret: "local", base: "http://127.0.0.1:" + server.address().port + "/v1" };
  const first = await runAgent(data, request, provider, {
    signal: AbortSignal.any([pause.signal, t.signal]),
    progress(event) { if (event.drafts) published.push(event.drafts); },
  });
  assert.equal(first.status, "paused");
  assert.ok(childId);
  const identity = sessionStore(session), bookmark = pausedRequest(identity);
  assert.deepEqual(bookmark.drafts.map(file => file.title), ["Parent", "Child"]);
  assert.deepEqual(published.at(-1), bookmark.drafts);
  assert.equal((await readDraft(identity, bookmark, childId)).html, "<p>draft</p>");
  assert.deepEqual(await readDraft(identity, { ...bookmark, admission: randomUUID() }), []);
  assert.deepEqual(await readDraft(identity, { ...bookmark, conversationId: -1 }), []);
  const resumed = await runAgent(data, { ...request, attemptId: randomUUID(), resumeFrom: request.requestId }, provider, { signal: t.signal });
  assert.match(missingVersion, /base_version/);
  assert.equal(latest.content_version, bookmark.drafts[1].revision);
  assert.deepEqual(resumed.workspaceFiles.map(file => file.html), ["<p>parent</p>", "<p>resumed</p>"]);
  assert.equal(resumed.workspaceFiles[1].id, childId);
});
