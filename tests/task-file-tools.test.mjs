import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = await mkdtemp(path.join(tmpdir(), "papersail-task-files-"));
process.env.XUYE_DATA = root;
const { db } = await import("../server/storage.mjs");
const { discoverSkills, skillRuntime } = await import("../server/skills.mjs");
const { createStage, taskEnvironment } = await import("../server/runtime/task-environment.mjs");
const { createAgentTools } = await import("../server/agent/tools.mjs");
const { onlineWorkspace } = await import("../server/workspace/online-files.mjs");
after(async () => {
  db.close();
  await rm(root, { recursive:true, force:true });
});

async function task(identity) {
  const skillSet = skillRuntime(discoverSkills());
  const stage = await createStage();
  const runtime = await taskEnvironment(stage, {}, skillSet, false, identity);
  const tools = createAgentTools({ ...runtime, skillSet, workspace:onlineWorkspace([]), network:{} });
  const call = (name, args) => tools.find(tool => tool?.name === name).execute(args, {env:runtime.env}, {});
  return { ...runtime, stage, call };
}

test("native tools accept the current snapshot by relative or absolute path, with read-only access", async () => {
  const { call, env, online } = await task("reader");
  const file = await online.put("guide.html", "draft");
  for (const target of [file, path.resolve(env.cwd, file)]) {
    assert.equal((await call("read", {path:target})).output[0].text, "draft");
    assert.ok((await call("edit", {path:target, edits:[{oldText:"draft", newText:"oops"}]})).isError);
    assert.ok((await call("write", {path:target, content:"oops"})).isError);
  }
  assert.ok((await call("read", {path:"../online/sub/../guide.html"})).isError);
  await online.put("guide.html", "updated");
  assert.equal((await call("read", {path:file})).output[0].text, "updated");
});

test("Agent skill packages stay read-only and workspace skills survive task cleanup", async () => {
  const { stage, call } = await task("author");
  const bundled = "skills/workbook-analysis/SKILL.md";
  assert.equal((await call("skill_load", {name:"workbook-analysis"})).isError, false);
  const source = (await call("read", {path:bundled})).output[0].text;
  assert.match(source, /name: workbook-analysis/);
  assert.ok((await call("write", {path:bundled, content:"oops"})).isError);
  assert.ok((await call("edit", {path:bundled, edits:[{oldText:"name: workbook-analysis", newText:"oops"}]})).isError);
  assert.equal((await call("read", {path:bundled})).output[0].text, source);

  const file = ".agents/skills/qa-revenue/SKILL.md";
  const content = "---\nname: qa-revenue\ndescription: Check revenue\n---\nUse gross revenue.\n";
  assert.ok(!(await call("write", {path:file, content})).isError);
  assert.ok(!(await call("edit", {path:file, edits:[{oldText:"gross", newText:"net"}]})).isError);
  await rm(stage, { recursive:true, force:true });

  const next = await task("reviewer");
  const loaded = await next.call("skill_load", {name:"qa-revenue"});
  assert.equal(loaded.isError, false, loaded.output[0].text);
  assert.match(loaded.output[0].text, /Use net revenue/);
  assert.equal((await next.call("read", {path:file})).output[0].text, content.replace("gross", "net"));
});
