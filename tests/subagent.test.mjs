import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "../server/node_modules/@earendil-works/chord/dist/context/index.js";
import { createModels, createFauxCore, createProvider, fauxAssistantMessage as reply, fauxToolCall, fauxThinking,
  fauxText } from "../server/node_modules/@earendil-works/pi-ai/dist/index.js";
import { createRegistry, defineExtension, Harness } from "../server/node_modules/@earendil-works/pi-durable/dist/index.js";
import { openNodeSqliteStorage } from "../server/node_modules/@earendil-works/pi-durable/dist/storage/sqlite/node.js";
import { childResults, subagentTool, submitChildren } from "../server/agent/subagent.mjs";
import { requestTokenMeter } from "../server/agent/token-usage.mjs";

const directory = await mkdtemp(path.join(tmpdir(), "papersail-subagent-"));
process.env.XUYE_DATA = directory;
const { agentHistory, transcriptPath, lastSubmittedConversation } = await import("../server/agent/history.mjs");
const { db } = await import("../server/storage.mjs");
await mkdir(path.join(directory, "agent"), { recursive: true });
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

// Only model responses are scripted. The scheduler, tool validation, child
// conversations, signal delivery, SQLite history and token meter are real.
async function run(t, responses, tool = subagentTool) {
  const file = transcriptPath("doc", t.name);
  const meter = requestTokenMeter();
  const faux = createFauxCore({});
  faux.setResponses(responses);
  const models = createModels();
  models.setProvider(createProvider({
    id: faux.provider, models: faux.models,
    auth: { apiKey: { name: "Faux", resolve: async () => ({ auth: {} }) } },
    api: meter.wrap({ stream: faux.stream, streamSimple: faux.streamSimple }),
  }));
  const registry = createRegistry();
  registry.install(defineExtension({ name: "workspace", tools: [tool] }));
  const h = await Harness.open(await openNodeSqliteStorage(file), { models, registry }, ctx);
  t.after(() => h.close(ctx));
  const root = await h.root(ctx, { agent: {
    model: { provider: faux.provider, modelId: faux.getModel().id },
    instructions: "Private parent instructions",
  } });
  const submission = await root.submit({
    type: "input", requestId: "parent", content: [{ type: "text", text: "Private parent context\nReferences: []\nUser: Analyze" }],
  }, ctx);
  const history = () => agentHistory("doc", t.name).turns;
  const children = () => root.commit(tx => tx.scanConversations({ ownerConversationId: root.id }, 10), ctx);
  return { h, file, meter, root, submission, history, children };
}

const delegate = tasks => reply(fauxToolCall("subagent", { tasks }), { stopReason: "toolUse" });

test("subagent parks for parallel isolated children and bills each response to the parent once", { timeout: 5000 }, async t => {
  const requests = [];
  const both = Promise.withResolvers();
  const child = async ({ messages }) => {
    requests.push(messages);
    if (requests.length === 2) both.resolve();
    await both.promise;
    return reply([fauxThinking("internal"), fauxText(JSON.parse(messages.at(-1).content).task + " answered")]);
  };
  const tasks = [{ task: "Pricing", context: "Monthly" }, { task: "Contracts", context: "Renewals" }];
  const { h, file, root, submission, meter, history, children } =
    await run(t, [delegate(tasks), child, child, reply("Parent summary")]);
  const settled = await submission.wait(ctx);
  assert.equal(settled.status, "done");
  const { messages } = await root.context(ctx);
  const receipt = messages.find(m => m.role === "toolResult");
  assert.deepEqual(JSON.parse(receipt.content[0].text), [{ text: "Pricing answered" }, { text: "Contracts answered" }]);
  const { items } = await children();
  assert.equal(items.length, 2);
  assert.deepEqual(receipt.details.conversationIds, items.map(c => c.id));
  for (const { id } of items) {
    const agent = await (await h.conversation(id, ctx)).agent(ctx);
    assert.deepEqual(agent.tools, []);
    assert.deepEqual(agent.callable, []);
    assert.deepEqual(agent.extensions, []);
  }
  assert.deepEqual(new Set(requests.map(m => JSON.parse(m.at(-1).content))), new Set(tasks));
  for (const request of requests) {
    assert.doesNotMatch(JSON.stringify(request), /Private parent/);
    assert.equal(request.filter(m => m.role === "user").length, 1);
  }
  const turns = history();
  assert.equal(turns.length, 1);
  assert.equal(turns[0].answerEntry, settled.answer);
  assert.equal(turns[0].submissions.length, 1);
  assert.deepEqual(turns[0].toolCalls.map(c => c.name), ["subagent"]);
  assert.equal(turns[0].contextTokens, messages.at(-1).usage.totalTokens);
  assert.deepEqual(turns[0].tokenUsage, meter.snapshot());
  assert.equal(lastSubmittedConversation(file), root.id);
});

test("replaying the same batch reuses child submissions while later rounds start fresh", async t => {
  const admissions = [], requests = [];
  const tool = {
    ...subagentTool,
    async execute(_, api, context) {
      const round = api.checkpoint ?? 0;
      const submit = () => submitChildren(api, context, "Review", [`Review ${round}`], round);
      const children = await submit();
      admissions.push([round, children, await submit()]);
      const { signals, results } = await childResults(api, context, children);
      if (signals.length) return { kind: "sleep", signals, checkpoint: round };
      if (round === 0) {
        const next = await submitChildren(api, context, "Review", ["Review 1"], 1);
        const { signals } = await childResults(api, context, next);
        if (signals.length) return { kind: "sleep", signals, checkpoint: 1 };
      }
      return { output: [{ type: "text", text: results[0].text }] };
    },
  };
  const check = ({ messages }) => {
    requests.push(messages.filter(m => m.role === "user").map(m => m.content));
    return reply("Verdict");
  };
  const { submission, children, history, meter } = await run(t, [
    delegate([{ task: "Review" }]), check, check, reply("End"),
  ], tool);
  assert.equal((await submission.wait(ctx)).status, "done");
  assert.deepEqual(requests, [["Review 0"], ["Review 1"]]);
  assert.equal((await children()).items.length, 2);
  for (const [, first, second] of admissions) assert.deepEqual(first, second);
  assert.equal(history()[0].toolCalls[0].status, "done");
  assert.deepEqual(history()[0].tokenUsage, meter.snapshot());
});

test("subagent refuses credentials and does not expose them to another conversation", async t => {
  const { submission, children, history } = await run(t, [
    delegate([{ task: "Review", context: 'Authorization: Bearer sample-test\n{"secret":"private-value"}' }]),
    reply("Credentials removed"),
  ]);
  await submission.wait(ctx);
  assert.equal((await children()).items.length, 0);
  const [call] = history()[0].toolCalls;
  assert.equal(call.status, "failed");
  assert.doesNotMatch(JSON.stringify(agentHistory("doc", t.name, call.key)), /sample-test|private-value/);
});

test("standalone text delegation cannot re-delegate and partial failures preserve useful answers", async t => {
  const { submission, root, children, history } = await run(t, [
    delegate([{ task: "A" }, { task: "B" }]),
    delegate([{ task: "nested" }]), reply("B done"), reply("Main answer"),
  ]);
  assert.equal((await submission.wait(ctx)).status, "done");
  const receipt = (await root.context(ctx)).messages.find(m => m.role === "toolResult");
  assert.equal(receipt.isError, false);
  const results = JSON.parse(receipt.content[0].text);
  assert.equal(results.filter(x => x.error).length, 1);
  assert.ok(results.some(x => x.text === "B done"));
  assert.equal((await children()).items.length, 2);
  assert.equal(history()[0].toolCalls.length, 1);
});

test("aborting a parked parent cancels owned model calls without leaking submissions", { timeout: 5000 }, async t => {
  const running = Promise.withResolvers();
  const pending = (_, { signal }) => new Promise(resolve => {
    signal.addEventListener("abort", () => resolve(reply("cancelled")), { once: true });
    running.resolve(signal);
  });
  const { h, file, root, submission, children, history } = await run(t, [delegate([{ task: "Check" }]), pending]);
  const signal = await running.promise;
  await root.abort(ctx);
  assert.ok(signal.aborted);
  assert.equal((await submission.wait(ctx)).reason, "aborted");
  const [child] = (await children()).items;
  await (await h.conversation(child.id, ctx)).waitForIdle(ctx);
  assert.equal(history().length, 1);
  assert.equal(lastSubmittedConversation(file), root.id);
});
