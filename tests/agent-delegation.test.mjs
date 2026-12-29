import assert from "node:assert/strict";
import { after, test } from "node:test";
import http from "node:http";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

const folder = await fs.mkdtemp(path.join(os.tmpdir(), "papersail-delegation-"));
process.env.XUYE_DATA = folder;
const { db } = await import("../server/storage.mjs");
const { runAgent, stopAgentTool } = await import("../server/agent/run.mjs");
const { contentVersion } = await import("../server/workspace/online-files.mjs");
const { createWorkbook } = await import("../shared/workbook.mjs");
const { replayWorkbookEdit } = await import("../shared/workbook-review.mjs");
after(async () => {
  db.close();
  await fs.rm(folder, { recursive: true, force: true });
});

const call = (name, args) => ({
  tool_calls: [{ index: 0, id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) } }],
});

// Only the model responses are scripted. Keep assertion failures in the test
// and always return a final answer so Pi can retire the owned conversations.
async function exercise(t, question, respond, onLive) {
  const doc = { id: randomUUID(), type: "文档", title: "Brief", html: "<p>Brief</p>" };
  const session = { id: randomUUID(), sourceId: doc.id, messages: [], contextWindow: 200000 };
  const request = { question, mode: "chat", refs: [], requestId: randomUUID() };
  let failure;
  const manifests = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let reply;
    try {
      const { tools = [], messages } = JSON.parse(raw);
      const names = tools.map(tool => tool.function.name).sort();
      const receipts = messages.filter(m => m.role === "tool");
      const input = messages.find(m => m.role === "user").content;
      const delegated = JSON.stringify(input).includes(question) ? {} : JSON.parse(input);
      reply = failure ? { content: "Stop" } : await respond({ doc, names, receipts, ...delegated });
    } catch (error) {
      failure ??= error;
      reply = { content: "Stop" };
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
    signal: t.signal,
    progress({ drafts, liveTools }) {
      if (liveTools) onLive?.(liveTools, id => stopAgentTool(doc.id, session.id, request.requestId, id));
      if (drafts) manifests.push(drafts);
    },
  }).catch(error => { throw failure ?? error; });
  if (failure) throw failure;
  return { result, manifests };
}

// Release model responses together without relying on timing or tool order.
function rendezvous(count = 2) {
  const { promise, resolve, reject } = Promise.withResolvers();
  let timer;
  return () => {
    timer ??= setTimeout(() => reject(Error("Not all children reached the same step")), 4000);
    if (--count === 0) {
      clearTimeout(timer);
      resolve();
    }
    return promise;
  };
}

test("Pi children isolate local files, share an HTML draft and recover from a concurrent version conflict",
  { timeout: 15000 }, async t => {
    const initial = "<main><h1>Heading</h1><button>Action</button></main>";
    const edits = { heading: ["Heading", "Plans"], button: ["Action", "Subscribe"] };
    const merged = "<main><h1>Plans</h1><button>Subscribe</button></main>";
    const written = rendezvous(), ready = rendezvous();
    const successes = [], conflicts = [];
    let parentTools, id, finalRead;

    function parent(doc, names, receipts) {
      const last = receipts.at(-1)?.content;
      switch (receipts.length) {
        case 0:
          parentTools = names;
          assert.ok(names.includes("subagent"));
          return call("write_online_html", { parent_id: doc.id, title: "Plans.html", content: initial });
        case 1:
          id = JSON.parse(last).id;
          assert.ok(id);
          return call("subagent", { tasks: Object.keys(edits).map(task => ({ task, context: id })) });
        case 2:
          assert.deepEqual(JSON.parse(last), [{ text: "heading done" }, { text: "button done" }]);
          return call("read_online_html", { id });
        case 3:
          finalRead = JSON.parse(last);
          return { content: "Complete" };
        default:
          assert.fail("Unexpected parent turn");
      }
    }

    const { result, manifests } = await exercise(t, "Delegate two edits", async ({ doc, names, receipts, task, context }) => {
      if (!task) return parent(doc, names, receipts);
      assert.equal(context, id);
      assert.deepEqual(names, parentTools.filter(name => name !== "subagent"));
      const [old_text, new_text] = edits[task];
      const page = initial.replace(old_text, new_text);
      const last = receipts.at(-1)?.content;
      switch (receipts.length) {
        case 0:
          return call("read_online_html", { id });
        case 1: {
          const snapshot = JSON.parse(last);
          assert.equal(snapshot.content, initial);
          assert.equal(snapshot.content_version, contentVersion(initial));
          return call("bash", { command: "printf '%s' '" + page + "' > page.html" });
        }
        case 2:
          await written();
          return call("read", { path: "page.html" });
        case 3:
          assert.equal(last, page);
          await ready();
          return call("edit_online_html", { id, base_version: JSON.parse(receipts[0].content).content_version,
            replace_all: true, import_file: "page.html" });
        case 4:
          if (last.includes("base_version")) {
            assert.match(last, /版本不匹配/);
            assert.match(last, /read_online_html/);
            conflicts.push(task);
            return call("read_online_html", { id });
          }
          assert.equal(JSON.parse(last).content_version, contentVersion(page));
          successes.push(task);
          return { content: task + " done" };
        case 5: {
          const latest = JSON.parse(last);
          assert.equal(latest.content, merged.replace(new_text, old_text));
          assert.equal(latest.content_version, contentVersion(latest.content));
          return call("edit_online_html", { id, base_version: latest.content_version, old_text, new_text });
        }
        case 6:
          assert.equal(JSON.parse(last).content_version, contentVersion(merged));
          return { content: task + " done" };
        default:
          assert.fail("Unexpected child turn");
      }
    });
    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, 1);
    assert.notEqual(successes[0], conflicts[0]);
    const firstEdit = initial.replace(...edits[successes[0]]);
    assert.deepEqual(manifests.map(files => files[0].revision), [initial, firstEdit, merged].map(contentVersion));
    assert.equal(finalRead.content, merged);
    assert.equal(finalRead.content_version, contentVersion(merged));
    assert.equal(result.workspaceFiles.length, 1);
    assert.equal(result.workspaceFiles[0].id, id);
    assert.equal(result.workspaceFiles[0].html, merged);
  });

test("four parallel Pi delegates deliver all file types and return answers in task order",
  { timeout: 15000 }, async t => {
    const sheet = "Sheet1", range = "B2:B4";
    const files = {
      table: { title: "Forecast", operations: [{ op: "set_cells", sheet,
        cells: [2, 3, 4].map(row => ({ cell: "A" + row, value: row })) }] },
      doc: { title: "Pricing", content: "<h1>Pricing</h1>" },
      canvas: { title: "Checkout", elements: [{ id: "start", type: "rectangle", text: "Subscribe", width: 100, height: 48 }] },
      html: { title: "Plans.html", content: "<main>Monthly plans</main>" },
    };
    const tasks = Object.keys(files);
    const ready = rendezvous(tasks.length);
    const ids = {};
    const { result, manifests } = await exercise(t, "Prepare four deliverables", async ({ task, receipts, doc }) => {
      if (!task) {
        if (!receipts.length) return call("subagent", { tasks: tasks.map(task => ({ task })) });
        assert.equal(receipts.length, 1);
        assert.deepEqual(JSON.parse(receipts[0].content), tasks.map(key => ({ text: key + " " + ids[key] })));
        return { content: "Delivered" };
      }
      if (task === "doc") {
        if (!receipts.length) return call("skill_load", { name: "prd-writing" });
        assert.match(receipts[0].content, /write_online_doc/);
        receipts = receipts.slice(1);
      }
      if (!receipts.length) {
        await ready();
        return call("write_online_" + task, { parent_id: doc.id, ...files[task] });
      }
      const { id, content_version } = JSON.parse(receipts[0].content);
      assert.ok(id, receipts[0].content);
      ids[task] = id;
      if (task === "table") {
        if (receipts.length === 1) return call("edit_online_table", { id, base_version: content_version,
          operations: [{ op: "fill_range", sheet, range, formula: "=A2*10" }] });
        const edit = JSON.parse(receipts[1].content);
        assert.deepEqual(edit.sample.map(cell => cell.value), [20, 40]);
        if (receipts.length === 2) return call("read_online_table", { id, sheet, range });
        const read = JSON.parse(receipts[2].content);
        assert.equal(read.content_version, edit.content_version);
        assert.deepEqual(read.cells.map(cell => [cell.content, cell.value]),
          [["=A2*10", 20], ["=A3*10", 30], ["=A4*10", 40]]);
      }
      return { content: task + " " + id };
    });
    assert.equal(result.answer, "Delivered");
    assert.ok(result.skillsUsed.includes("prd-writing"));
    assert.equal(result.workspaceFiles.length, 4);
    const deliveries = new Map(result.workspaceFiles.map(file => [file.id, file]));
    assert.equal(deliveries.size, 4);
    // Each write publishes a growing set of drafts. The formula edit must
    // retain every file already shown, regardless of which child finished first.
    let visible = new Set();
    for (const manifest of manifests) {
      const current = new Set(manifest.map(file => file.id));
      assert.ok(visible.isSubsetOf(current));
      visible = current;
    }
    assert.deepEqual(visible, new Set(deliveries.keys()));
    for (const task of tasks) assert.equal(deliveries.get(ids[task]).title, files[task].title);
    assert.equal(deliveries.get(ids.doc).html, files.doc.content);
    assert.equal(deliveries.get(ids.html).html, files.html.content);
    assert.equal(deliveries.get(ids.canvas).drawing.elements[0].text, "Subscribe");
    const book = replayWorkbookEdit(createWorkbook(), deliveries.get(ids.table).workbookEdit);
    assert.equal(book.sheets[0].cells.A4.value, 4);
    assert.equal(book.sheets[0].cells.B4.formula, "=A4*10");
  });

test("child Bash reports progress to its parent and stopping only the command lets both finish",
  { timeout: 12000 }, async t => {
    let stop, childOutput, parentTaskId;
    const {result} = await exercise(t, "Delegate a command", ({receipts, task}) => {
      if (!receipts.length) return !task
        ? call("subagent", {tasks:[{task:"Run a command"}]})
        : call("bash", {command:"echo child-progress; sleep 6; echo should-not-finish"});
      if (!task) {
        assert.match(receipts.at(-1).content, /Child recovered/);
        return {content:"Parent recovered"};
      }
      childOutput = receipts.at(-1).content;
      return {content:"Child recovered"};
    }, (live, interrupt) => {
      const child = live.find(c => c.name === "bash" && c.canStop && c.output?.includes("child-progress"));
      if (!child || stop) return;
      parentTaskId = live.find(c => c.name === "subagent")?.taskId;
      stop = interrupt(child.taskId)
        .then(reply => ({reply, child}), error => ({error}));
    });
    assert.ok(stop);
    const {child,reply,error} = await stop;
    if (error) throw error;
    assert.ok(parentTaskId);
    assert.equal(child.parentTaskId,parentTaskId);
    assert.equal(reply.status,"stopping");
    assert.doesNotMatch(childOutput,/should-not-finish/);
    assert.equal(result.answer,"Parent recovered");
  });

test("even a fabricated nested subagent call cannot spawn a grandchild or block a sibling",
  { timeout: 10000 }, async t => {
    let refused = false;
    const { result } = await exercise(t, "Check delegation limits", ({ task, names, receipts }) => {
      if (!task) {
        if (!receipts.length) return call("subagent", {tasks:[{task:"nested"},{task:"peer"}]});
        const answers = JSON.parse(receipts[0].content);
        assert.deepEqual(answers, [{text:"Blocked"}, {text:"Created"}]);
        return {content:"Finished"};
      }
      assert.ok(!names.includes("subagent"));
      if (task === "peer") {
        if (!receipts.length) return call("write_online_doc", {title:"Peer result",parent_id:null,content:"<p>OK</p>"});
        assert.ok(JSON.parse(receipts[0].content).id);
        return {content:"Created"};
      }
      assert.equal(task, "nested");
      if (!receipts.length) return call("subagent", {tasks:[{task:"grandchild"}]});
      assert.match(receipts[0].content, /subagent|unknown tool|not found|not available/i);
      refused = true;
      return {content:"Blocked"};
    });
    assert.ok(refused);
    assert.deepEqual(result.workspaceFiles.map(f => f.title), ["Peer result"]);
  });
