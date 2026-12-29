import assert from "node:assert/strict";
import test from "node:test";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { EditorState } from "@tiptap/pm/state";
import { createCompletionHistory } from "../src/editor/completion-history.js";

const schema = getSchema([StarterKit, TableKit]);
const node = (type, ...children) => schema.node(type, null, children);
const p = text => node("paragraph", schema.text(text));

function editor(...blocks) {
  const history = createCompletionHistory();
  let state = EditorState.create({ doc: node("doc", ...blocks) });
  return { ...history, edit(make) {
    const tr = make(state.tr);
    history.record(tr);
    state = state.apply(tr);
  } };
}

test("正文补全合并同一列表项的拼音、候选词和逐字输入，保留不同字段的编辑顺序", () => {
  const heading = node("heading", schema.text("配置"));
  const first = node("listItem", p("厂商")), second = node("listItem", p("型号"));
  const h = editor(heading, node("orderedList", first, second));
  h.edit(tr => tr.insertText("说明", 3));
  const pos = heading.nodeSize + 2 + 3 + "厂商".length;
  h.edit(tr => tr.insertText("：zhi", pos).setMeta("composition", 1).setTime(1000));
  h.edit(tr => tr.insertText("只", pos + 1, pos + 4).setMeta("composition", 1).setTime(8000));
  h.edit(tr => tr.insertText("读", pos + 2).setTime(8100));
  h.edit(tr => tr.insertText("：只读", pos + 3 + first.nodeSize));
  assert.deepEqual(h.recent(), [
    {before:"配置",after:"配置说明"},
    {before:"厂商",after:"厂商：只读"},
    {before:"型号",after:"型号：只读"},
  ]);
});

test("退格、重新输入和恢复原文用净变化表示，不保留取消的输入", () => {
  const h = editor(p("主机：必填"));
  h.edit(tr => tr.delete(5, 6));
  h.edit(tr => tr.delete(4, 5));
  assert.deepEqual(h.recent(), [{deleted:true,after:"主机："}]);
  assert.equal(h.restoresDeletion(4,"必填"),true);
  assert.equal(h.restoresDeletion(2,"必填"),false);
  h.edit(tr => tr.insertText("选", 4).insertText("填", 5));
  assert.equal(h.restoresDeletion(4,"必填"),false);
  assert.deepEqual(h.recent(), [{before:"主机：必填",after:"主机：选填"}]);
  h.edit(tr => tr.insertText("必填", 4, 6));
  assert.deepEqual(h.recent(), []);
});

test("补全历史忽略表格、代码、格式与程序写入，切换文档清空", () => {
  const table = node("table", node("tableRow", node("tableCell", p("表格"))));
  const h = editor(table, node("codeBlock", schema.text("code")), p("正文"));
  h.edit(tr => tr.insertText("值", 6));
  h.edit(tr => tr.insertText("!", table.nodeSize + 1 + 5));
  h.edit(tr => tr.addMark(4, 6, schema.mark("bold")));
  h.edit(tr => tr.insertText("！", tr.doc.content.size - 1).setMeta("skipAutoCompletion", true));
  assert.deepEqual(h.recent(), []);
  h.edit(tr => tr.insertText("补充", tr.doc.content.size - 1));
  assert.deepEqual(h.recent(), [{before:"正文！",after:"正文！补充"}]);
  h.edit(tr => tr.replaceWith(0, tr.doc.content.size, p("另一篇")).setMeta("preventUpdate", true));
  assert.deepEqual(h.recent(), []);
});

test("正文链接仅保留可见文字，资源属性和整篇替换不进入历史", () => {
  const link = schema.mark("link", {href:"https://example.invalid/private-token"});
  const h = editor(node("paragraph", schema.text("附件", [link])));
  h.edit(tr => tr.insertText("说明", 3));
  assert.deepEqual(h.recent(), [{before:"附件",after:"附件说明"}]);
  h.edit(tr => tr.replaceWith(0, tr.doc.content.size, p("新文档")));
  assert.deepEqual(h.recent(), []);
});

test("长段落删除后不会把删掉的内容作为历史传给模型", () => {
  const h = editor(p("甲".repeat(50) + "乙".repeat(140)));
  h.edit(tr => tr.insertText("示例ABC", 51).setTime(1000));
  h.edit(tr => tr.delete(51,56).setTime(8000));
  assert.ok(h.restoresDeletion(51,"示例ABC"));
  assert.doesNotMatch(JSON.stringify(h.recent()), /示例ABC/);
});

test("最近编辑条数和长段落摘录长度受限，连续输入只保留最后结果", () => {
  const h = editor(p("甲".repeat(500) + "乙".repeat(500)), ...Array.from({length:6}, () => p("短")));
  h.edit(tr => tr.insertText("新增", 501));
  h.edit(tr => tr.insertText("内容", 503));
  const [entry] = h.recent();
  assert.equal(h.recent().length, 1);
  assert.ok(entry.before.length <= 120 && entry.after.length <= 120);
  assert.match(entry.after, /甲新增内容乙/);
  for (let i = 0; i < 6; i++) h.edit(tr => tr.insertText(String(i), 1008 + 4 * i));
  assert.deepEqual(h.recent().map(e => e.after), ["短0","短1","短2","短3","短4","短5"]);
  h.clear();
  assert.deepEqual(h.recent(), []);
});

test("代码编辑历史只在原代码块中生效，替换后的旧内容不会重新发出",()=>{
  const history = createCompletionHistory({includeCode:true});
  const initial = node("doc",node("codeBlock",schema.text("foo")),node("codeBlock",schema.text("bar")));
  let state = EditorState.create({doc:initial});
  const tr = state.tr.insertText("()",4);
  history.record(tr);
  state = state.apply(tr);
  assert.deepEqual(history.recent(true,state.doc.resolve(4)),[{before:"foo",after:"foo()"}]);
  assert.deepEqual(history.recent(true,state.doc.resolve(9)),[]);
  assert.deepEqual(history.recent(),[]);
  const next = state.tr.insertText("baz",1,4);
  history.record(next);
  assert.deepEqual(history.recent(true,next.doc.resolve(3)).map(x=>x.after),["baz()"]);
});
