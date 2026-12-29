import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");

const current = text => JSON.parse(/Current online file: (.*)/.exec(text)[1]);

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

test("instructions and bundled skills route edits by destination, including continuations and uploads", () => {
  const doc = {id:"doc",type:"文档"};
  const instructions = agentInstructions({doc});
  const skills = skillRuntime(discoverSkills());
  const prd = skills.load("prd-writing");
  const analysis = skills.load("workbook-analysis");
  for (const kind of ["doc","html","canvas","table"]) {
    for (const verb of ["read","grep","write","edit"]) assert.ok(instructions.includes(verb + "_online_" + kind));
  }
  assert.match(instructions, /edit_online_folder/);
  assert.match(instructions, /write_online_folder/);
  assert.doesNotMatch(instructions, /(?:read|write|edit)_online_file\b/);
  for (const text of [instructions, prd]) {
    assert.match(text, /insert_image.*image_id.*insert_video.*video_id.*path/);
    assert.match(text, /anchor:.*B1.*T1.*side:.*before.*after/);
    assert.match(text, /edit_online_doc/);
    assert.match(text, /write_online_html\(\{parent_id/);
    assert.match(text, /edit_online_html\(\{id,base_version,replace_all:true,import_file:/);
  }
  assert.doesNotMatch(prd, /edit_online_table|(?:edit|write)_online_file\b/);
  assert.doesNotMatch(instructions + prd + analysis, /draw_online_canvas|type:['"](?:document|spreadsheet|canvas|html)['"]/);
  for (const text of [prd, continuationInput(true, false)[0].text, continuationInput(false, false)[0].text]) {
    assert.match(text, /edit_online_doc\(\{id,base_version:content_version,append:true,content\}\)/);
    assert.match(text, /latest content_version/);
  }
  const [upload] = agentInput({doc,docs:[doc],html:"",req:{question:"Import"},images:[],
    references:{list:[], pictures:[], hasTableUpload:true}});
  for (const text of [analysis,upload.text]) {
    for (const kind of ["doc","table"]) {
      for (const verb of ["write","edit"]) assert.ok(text.includes(verb + "_online_" + kind));
    }
    assert.doesNotMatch(text, /write_online_file/);
  }
});

test("imported skills with former tool names get current file-type guidance", async () => {
  const dir = await mkdtemp(path.join(directory, "legacy-"));
  const name = "legacy";
  const original = "Use write_file, edit_file or draw_online_canvas. For HTML use read_online_file, write_online_file and edit_online_file.";
  await writeFile(path.join(dir, "SKILL.md"), original);
  const skill = {dir, name, file:"skills/legacy/SKILL.md", description:"Legacy tools"};
  const instructions = skillRuntime({skills:new Map([[name,skill]])}).load(name);
  assert.match(instructions, /draw_online_canvas → edit_online_canvas/);
  assert.match(instructions, /write_file → write_online_doc.*write_online_table.*write_online_html/);
  assert.match(instructions, /edit_file → edit_online_doc.*edit_online_table.*edit_online_html/);
  assert.match(instructions, /read_online_file → .*grep tool with patterns/);
  assert.match(instructions, /write_online_file → write_online_folder.*matching write tool/);
  assert.match(instructions, /edit_online_file → the matching edit tool/);
  assert.match(instructions, /Omit type/);
  assert.match(instructions, /Move or rename via the matching edit tool with id and title or parent_id/);
  assert.ok(instructions.includes(original));
});

test("scoped prompts use only the selection editor for their file type", () => {
  for (const type of ["文档", "需求文档", "交互 HTML"]) {
    const doc = {id:"doc",type};
    const scoped = agentInstructions({doc,scoped:true,workbookReferenced:true});
    assert.deepEqual([...new Set(scoped.match(/(?:write|edit)_online_\w+/g))],
      [type === "交互 HTML" ? "edit_online_html" : "edit_online_doc"]);
    if (type === "交互 HTML") {
      assert.match(scoped, /edit_online_html\(\{id,content\}\)/);
      continue;
    }
    const cells = agentInstructions({doc,scoped:true,scopedImport:true});
    assert.match(cells, /edit_online_doc.*import_file/);
    assert.match(cells, /edit_online_doc\(\{id,base_version,operations\}\)/);
    assert.doesNotMatch(cells, /edit_online_file|edit_online_html|edit_online_table/);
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
    const ref = { type:page.type, read_online_html:{id:page.id} };
    const snapshots = onlineSnapshots(online, onlineWorkspace(docs, doc.id));
    const currentFile = await snapshots.prepare(doc.id, [ref]);
    function prompt(snapshot) {
      const [input] = agentInput({ doc, docs, req:{question:"Verify"}, currentFile:snapshot,
        html:doc.html, images:[], references:{list:[ref],pictures:[]} });
      return input.text;
    }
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

test("a truncated HTML prompt supports one batched search and one verified online edit", async () => {
  const stage = await mkdtemp(path.join(directory, "html-"));
  const online = await sessionOnline(stage, "html");
  const prefix = "<main>" + "<p>🖥️</p>".repeat(8000);
  const html = prefix + "<h1>主机名称</h1><button>购买资源包</button></main>";
  const doc = { id:"hosts", type:"交互 HTML", title:"Hosts", html };
  const workspace = onlineWorkspace([doc], doc.id);
  workspace.snapshots = onlineSnapshots(online, workspace);
  const currentFile = await workspace.snapshots.prepare(doc.id, []);
  const [input] = agentInput({doc, docs:[doc], html, currentFile, images:[],
    references:{list:[], pictures:[]}, req:{question:"Update the labels"}});
  assert.match(input.text, /simple wording or style changes.*edit_online_html.*No local draft or browser check/i);
  assert.match(input.text, /add another HTML page.*write_online_html/);
  assert.doesNotMatch(input.text, /(?:write|edit)_online_file\b/);
  assert.match(agentInstructions({doc}), /new PRD use write_online_doc\(\{parent_id,title,content\}\)/);
  assert.match(agentInstructions({doc}), /replace_all:true,import_file:/);
  assert.doesNotMatch(agentInstructions({doc,scoped:true}), /import_file/);
  const page = current(input.text);
  assert.equal(page.truncated, true);
  assert.equal(page.length, html.length);
  assert.ok(!page.content.includes("主机名称"));

  const tools = onlineFileTools(workspace);
  async function call(name, args) {
    const result = await tools.find(tool => tool.name === name).execute(args);
    assert.equal(result.isError, false, result.output[0].text);
    return JSON.parse(result.output[0].text);
  }
  const {results:found, content_version} = await call("grep_online_html", {id:page.id, patterns:["主机名称", "购买资源包"]});
  assert.equal(content_version, page.content_version);
  assert.deepEqual(found.map(result => result.count), [1, 1]);
  const labels = ["主机ID", "余额充值"];
  const edits = found.map(({matches}, i) => ({old_text:matches[0].content, new_text:labels[i]}));
  const receipt = await call("edit_online_html", {id:page.id, base_version:content_version, list:edits});
  const updated = prefix + "<h1>主机ID</h1><button>余额充值</button></main>";
  assert.equal(receipt.count, 2);
  for (const [index, label] of labels.entries()) {
    const change = receipt.changes.find(change => change.item === index + 1);
    assert.ok(change?.snippet.includes(label));
    assert.equal(change.snippet, updated.slice(change.snippet_offset, change.snippet_offset + change.snippet.length));
  }
  assert.equal(receipt.content_version, contentVersion(updated));
  assert.equal(receipt.path, page.path);
  assert.equal(await readFile(path.resolve(stage, "work", page.path), "utf8"), updated);
  assert.equal(doc.html, html);
});
