import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, after } from "node:test";
import { onlineFileTypes } from "../shared/workspace-files.mjs";

const directory = await mkdtemp(path.join(tmpdir(), "papersail-language-"));
process.env.XUYE_DATA = directory;
process.env.XUYE_PASSWORD = "local-test";
const { db } = await import("../server/storage.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});
const { agentInstructions, agentInput, continuationInput } = await import("../server/agent/prompts.mjs");
const { discoverSkills, skillRuntime } = await import("../server/skills.mjs");
const { userInput } = await import("../server/agent/history.mjs");
const { sessionOnline } = await import("../server/runtime/session-online.mjs");
const { onlineSnapshots } = await import("../server/workspace/online-snapshots.mjs");
const { onlineWorkspace, contentVersion } = await import("../server/workspace/online-files.mjs");

test("the default skills and task instructions use English across file types", () => {
  const skills = skillRuntime(discoverSkills());
  for (const name of ["prd-writing", "workbook-analysis"]) {
    const instructions = skills.load(name);
    assert.doesNotMatch(instructions, /\p{Script=Han}/u);
    assert.match(instructions, /\.\.\/online\//);
  }
  for (const [key, type] of Object.entries(onlineFileTypes)) {
    const doc = { id: "id", title: "Trial", type, scene: [] };
    const canvas = key === "canvas";
    for (const scoped of [false, true]) {
      const instructions = agentInstructions({ doc, canvas, scoped, skills: skills.instructions, hasPictures: true });
      assert.match(instructions, /language of the latest user request/);
      assert.match(instructions, /\.\.\/online\//);
      assert.doesNotMatch(instructions + continuationInput(false, scoped)[0].text, /\p{Script=Han}/u);
    }
    const [input] = agentInput({doc, docs: [doc], canvas, html: "", images: [], req: {question: "Read"},
      references: {list: [{type, id: doc.id}], pictures: []}});
    assert.ok(input.text.includes(JSON.stringify({ type: key, id: doc.id })));
    assert.doesNotMatch(input.text, /\p{Script=Han}/u);
  }
});

test("history restores questions and sheet selections from both prompt formats", () => {
  const question = "帮我算一下\n收入";
  const ref = {kind:"sheet_range", id:"file", title:"报表", sheet:"id", sheet_name:"汇总", ranges:["A2:B3"], content_version:"v"};
  const doc = {id:"id", type:"文档", title:"需求"};
  const [input] = agentInput({ doc, docs:[doc], html:"<p>原文</p>", images:[], req:{question},
    references:{list:[ref], pictures:[]} });
  assert.match(input.text, /<p>原文<\/p>/);
  const expected = {q:question, refsUsed:[{kind:ref.kind, id:ref.id, title:ref.title, sheet:ref.sheet,
    sheetName:ref.sheet_name, ranges:ref.ranges, version:ref.content_version}]};
  assert.deepEqual(userInput(input.text), expected);
  assert.deepEqual(userInput("旧版\n引用：" + JSON.stringify([ref]) + "\n用户：" + question), expected);
});

test("Agent prompts pass through task-relative paths and versions only for prepared snapshots", async () => {
  const stage = await mkdtemp(path.join(directory, "stage-"));
  const online = await sessionOnline(stage, "prompt");
  const page = { id:"ref", type:"交互 HTML", html:"<p>Reference</p>" };
  for (const type of ["文档", "表格", "交互 HTML", "原型画布"]) {
    const doc = { id:"current", title:"Trial", type, scene:[], html:"<p>Sample</p>" };
    const docs = [doc, page];
    const ref = { type:page.type, read_online_file:{id:page.id} };
    const snapshots = onlineSnapshots(online, onlineWorkspace(docs, doc.id));
    const currentFile = await snapshots.prepare(doc.id, [ref]);
    function prompt(snapshot) {
      const [input] = agentInput({ doc, docs, req:{question:"Verify"}, currentFile:snapshot,
        html:doc.html, images:[], references:{list:[ref],pictures:[]} });
      return input.text;
    }
    const current = text => JSON.parse(/Current online file: (.*)/.exec(text)[1]);
    const text = prompt(currentFile);
    const [reference] = JSON.parse(/References: (.*)/.exec(text)[1]);
    for (const file of [current(text), reference]) {
      assert.match(file.path, /^\.\.\/online\/[^/]+$/);
      const snapshot = await readFile(path.resolve(stage, "work", file.path), "utf8");
      assert.equal(file.content_version, contentVersion(snapshot));
    }
    assert.equal(current(text).path, currentFile.path);
    assert.equal(reference.path, ref.path);
    assert.equal(current(prompt()).path, undefined);
  }
  const doc = { id:"work", type:"文档" };
  const limited = agentInstructions({doc, scoped:true, scopedImport:true});
  assert.match(limited, /import_file/);
  assert.match(limited, /inside the selection/);
  assert.doesNotMatch(agentInstructions({doc, scoped:true}), /\bbash\b/i);
  assert.match(agentInstructions({doc:{ ...doc, type:"表格" }}), /pip install and npm install/);
});
