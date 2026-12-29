import assert from "node:assert/strict";
import { after, test } from "node:test";
import http from "node:http";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

const folder = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-review-"));
process.env.XUYE_DATA = folder;
const { db } = await import("../server/storage.mjs");
const { runAgent, stopAgentTool, runningRequest } = await import("../server/agent/run.mjs");
const { sessionStore, agentHistory } = await import("../server/agent/history.mjs");
after(async () => {
  db.close();
  await fs.rm(folder, { recursive: true, force: true });
});

// Only the model service is scripted. Each command runs in the real task environment.
async function exercise(t, { commands, decide, onLive, delay }) {
  const doc = { id: randomUUID(), type: "文档", title: "Test", html: "<p>private document</p>" };
  const session = { id: randomUUID(), sourceId: doc.id, messages: [], contextWindow: 200000 };
  const identity = sessionStore(session);
  const request = { question: "Inspect progress", mode: "chat", refs: [], requestId: randomUUID() };
  const turns = [], reviews = [], events = [], actions = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw);
    let reply;
    if (!payload.tools?.length) {
      reviews.push(payload);
      reply = { content: await decide?.(reviews.length, res) ?? "CONTINUE" };
      if (res.destroyed) return;
    } else {
      turns.push(payload);
      reply = turns.length === 1 ? { tool_calls: commands.map((command, index) => ({
        index, id: randomUUID(), type: "function", function: { name: "bash", arguments: JSON.stringify({ command }) },
      })) } : { content: "Done" };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [[{ role: "assistant", ...reply }, null], [{}, reply.tool_calls ? "tool_calls" : "stop"]])
      res.write("data: " + JSON.stringify({ id: "test", model: "test", object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const provider = { name: "test", model: "test", secret: "local", base: "http://127.0.0.1:" + server.address().port + "/v1" };
  const result = await runAgent({ doc, docs: [doc], session }, request, provider, {
    reviewDelayMs: delay, signal: t.signal,
    progress(event) {
      if (!event.liveTools) return;
      events.push(event.liveTools);
      if (onLive) actions.push(onLive(event.liveTools, runningRequest(identity),
        (id, attempt = request.requestId) => stopAgentTool(doc.id, session.id, attempt, id)));
    },
  });
  await Promise.all(actions);
  assert.equal(runningRequest(identity), null);
  const history = agentHistory(doc.id, session.id).turns;
  assert.equal(history.length, 1);
  assert.ok(result.userEntry > 0);
  assert.equal(result.userEntry, history[0].entry);
  assert.equal(history[0].toolCalls.length, commands.length);
  return { result, turns, reviews, events, history };
}

test("a fast Bash cancels the Pi sleep and does not request a progress assessment", { timeout: 10000 }, async t => {
  const { reviews, result, turns } = await exercise(t, { commands: ["echo done"] });
  assert.equal(reviews.length, 0);
  assert.equal(result.toolCalls[0].status, "done");
  assert.equal(turns.length, 2);
  const names = turns[0].tools.map(t => t.function.name);
  for (const kind of ["canvas", "doc", "table", "html"]) {
    for (const verb of ["read", "grep", "write", "edit"]) {
      const name = verb + "_online_" + kind;
      assert.ok(names.includes(name), name);
    }
  }
  for (const name of ["list_online_files", "subagent"]) assert.ok(names.includes(name), name);
  for (const name of ["read_online_file", "write_online_file", "edit_online_file"]) assert.ok(!names.includes(name), name);
  for (const name of ["write_online_html", "edit_online_html"]) {
    const {properties} = turns[0].tools.find(t => t.function.name === name).function.parameters;
    assert.equal(properties.type, undefined);
    assert.equal(properties.import_file.type, "string");
  }
  assert.ok(!names.some(n => /codemode|tool_search|draw_online_canvas/.test(n)));
});

test("Pi wakes a separate reviewer, continues, then stops just the stalled command", { timeout: 12000 }, async t => {
  const { result, turns, reviews, events, history } = await exercise(t, {
    commands: ["echo started; printf 'token=privatevalue\\n'; sleep 0.35; echo blocked; sleep 20"],
    delay: 280, decide: n => n === 1 ? "CONTINUE" : "STOP",
  });
  assert.equal(reviews.length, 2);
  assert.match(JSON.stringify(reviews.at(-1)), /blocked/);
  assert.doesNotMatch(JSON.stringify(reviews), /private document|privatevalue|edit_online_/);
  assert.equal(turns.length, 2);
  assert.equal(history[0].toolCalls[0].status, "interrupted");
  assert.equal(result.toolCalls[0].status, "interrupted");
  assert.ok(events.flat().some(t => t.output.includes("started")));
  assert.doesNotMatch(JSON.stringify(events), /privatevalue/);
  assert.deepEqual(events.at(-1), []);
});

test("only the matching request can stop a running command, and its sibling completes", { timeout: 12000 }, async t => {
  let stopped = false;
  const { result, events } = await exercise(t, { commands: ["echo waiting; sleep 20", "sleep 1; echo completed"],
    async onLive(tools, current, stop) {
      const target = tools.find(t => t.output.includes("waiting"));
      if (stopped || tools.length !== 2 || !target) return;
      stopped = true;
      assert.equal(current.liveTools.length, 2);
      await assert.rejects(stop(target.taskId, randomUUID()));
      await assert.rejects(stop(999999));
      assert.equal((await stop(target.taskId)).status, "stopping");
    },
  });
  assert.ok(stopped);
  assert.deepEqual(result.toolCalls.map(t => t.status).sort(), ["done", "interrupted"]);
  assert.deepEqual(events.at(-1), []);
});

test("no log output or an invalid decision does not kill the tool", { timeout: 12000 }, async t => {
  const { result, reviews } = await exercise(t, {
    commands: ["sleep 0.5; echo progress; sleep 0.75"],
    delay: 250, decide: n => n === 1 ? "STOP" : "ambiguous",
  });
  assert.ok(reviews.length >= 2);
  assert.equal(result.toolCalls[0].status, "done");
});

test("Bash completing during a model check cancels the reviewer and delivers the result", { timeout: 10000 }, async t => {
  let closed = false;
  const { result, reviews, turns } = await exercise(t, {
    commands: ["echo start; sleep 0.7; echo finished"], delay: 200,
    decide: (_, response) => new Promise(resolve => {
      response.on("close", () => { closed = true; resolve("STOP"); });
    }),
  });
  assert.equal(reviews.length, 1);
  assert.ok(closed);
  assert.equal(turns.length, 2);
  assert.match(turns[1].messages.at(-1).content, /finished/);
  assert.equal(result.toolCalls[0].status, "done");
});
