import assert from "node:assert/strict";
import test from "node:test";
import { PASTE_ATTACHMENT_THRESHOLD, splitPastedText, TEXT_ATTACHMENT_EXTENSIONS } from "../shared/pasted-text.mjs";

function split(text) {
  const result = splitPastedText(text);
  const { before, opening = "", source, closing = "", after, ext } = result;
  assert.equal(before + opening + source + closing + after, text);
  assert.ok([...TEXT_ATTACHMENT_EXTENSIONS, "csv", "tsv"].includes(ext));
  return result;
}

test("single pastes are measured in UTF-16 units and only detach above 8192", () => {
  assert.equal(PASTE_ATTACHMENT_THRESHOLD, 8192);
  assert.equal(splitPastedText(""), null);
  const boundary = "🚀".repeat(4096);
  assert.equal(splitPastedText(boundary), null);
  assert.deepEqual(split(boundary + "界"), { before: "", source: boundary + "界", after: "", ext: "txt" });
});

test("a full copied page becomes one HTML attachment with surrounding requirements in the question", () => {
  const before = "改造这个页面：\r\n";
  const source = '<!DOCTYPE html>\n<HTML lang="zh-CN"><body><script>const sample = "</html>";</script>' +
    "<div>沐曦算力集群</div>".repeat(25000) + "</body></HTML>";
  const after = "\n\n1. 保留现有 45 个模型。\n2. 新增三个可租用算力卡片，使用模拟数据。";
  assert.ok(source.length > 421102);
  assert.deepEqual(split(before + source + after), { before, source, after, ext: "html" });
  assert.deepEqual(split(source + "帮我改一下"), { before: "", source, after: "帮我改一下", ext: "html" });
  const raw = "\uFEFF\r\n" + source + "  \r\n";
  assert.equal(split(raw).source, raw);
});

test("fenced code retains original line endings, instructions and reversible fence boundaries", () => {
  const before = "Please check the code\r\n", opening = "````Python\r\n";
  const source = 'text = """\r\n```\r\n' + "示例".repeat(4500) + '\r\n"""\r\n';
  const closing = "````", after = "\r\nKeep the output in Chinese.";
  assert.deepEqual(split(before + opening + source + closing + after),
    { before, opening, source, closing, after, ext: "py" });
  const page = "<html>" + "a".repeat(9000) + "</html>\n";
  assert.equal(split("~~~html\n" + page + "~~~").source, page);
  assert.equal(split("```\n" + page + "```").ext, "html");
  assert.equal(split("```constructor\n" + page + "```").ext, "html");
});

test("embedded snippets, incomplete fences and malformed source are left intact", () => {
  const long = "x".repeat(16000);
  for (const text of [
    "<html>example</html>\n" + long,
    "Use this HTML\n<html><body>" + long,
    "const source = `<html>" + long + "</html>`;",
    JSON.stringify({ example: "<html>" + long + "</html>" }),
    "```html\n<html>" + long + "</html>",
    "```js\n" + long + "\n```\nA second example\n```js\nlet x = 0\n```",
    "\n".repeat(10000) + "<html>x</html>",
    "`".repeat(500000),
  ]) assert.equal(split(text).source, text);
});

test("recognizes common raw source and table formats without changing their contents", () => {
  for (const [ext, line] of [
    ["html", "<div>原型</div>"], ["md", "# 需求背景"],
    ["py", "import json"], ["js", 'import React from "react";'], ["js", "const total = 2;"],
    ["csv", '100,"a,b",150'], ["tsv", "业务线\t组别\t绩效"], ["txt", "Please design this page."],
  ]) {
    const text = (line + "\r\n").repeat(2000);
    assert.deepEqual(split(text), { before: "", source: text, after: "", ext });
  }
  assert.equal(split(JSON.stringify({ models: Array(3000).fill(42) })).ext, "json");
});
