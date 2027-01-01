import { test } from "node:test";
import assert from "node:assert/strict";
import { diffArrays } from "diff";
import { sourceDiff } from "../src/workspace/source-diff.mjs";

const rows = (n, label) => Array.from({ length: n }, (_, i) => "  <p>" + label + i + "</p>\n");

function compare(left, right) {
  const parts = sourceDiff(left, right);
  // Either decision must preserve the source bytes, including the last newline.
  assert.deepEqual(parts.flatMap(p => p.added ? [] : p.value), left);
  assert.deepEqual(parts.flatMap(p => p.removed ? [] : p.value), right);
  return parts.filter(p => !p.added && !p.removed).flatMap(p => p.value);
}

test("large HTML insertions keep the surrounding source and distant edits separate", () => {
  const top = ["<!DOCTYPE html>\r\n", "<main>\n"];
  const body = rows(3000, "original");
  const end = ["</main>\n", "<script>run()</script>"];
  const left = [...top, "<h1>Title</h1>\n", ...body, ...end];
  const right = [...top, "<h1>New title</h1>\n", ...body, ...rows(1400,"new"), ...end];
  assert.deepEqual(compare(left,right), [...top, ...body, ...end]);
  assert.deepEqual(compare(right,left), [...top, ...body, ...end]);
});

test("large balanced replacements retain matching lines inside repeated markup", () => {
  const middle = Array(420).fill("  <div>Common</div>\r\n");
  const left = [...rows(320,"old"), ...middle, ...rows(360,"old footer")];
  const right = [...rows(320,"new"), ...middle, ...rows(360,"new footer")];
  assert.deepEqual(compare(left,right), middle);
});

test("dispersed edits and moved sections preserve ordered matches", () => {
  const left = rows(2400, "course");
  const right = left.map((s,i) => i%4 === 0 ? s.replace("course","item") : s);
  assert.deepEqual(compare(left,right), left.filter((_,i) => i%4 !== 0));
  const shifted = [...left.slice(800), ...left.slice(0,800)];
  assert.deepEqual(compare(left,shifted), left.slice(800));
});

test("small edits keep the previous decision indices and unrelated HTML stays a replacement", () => {
  const left = ["<main>\n","<p>Same</p>\n","<p>Same</p>\n","</main>"];
  const right = ["<main>\n","<p>Other</p>\n","<p>Same</p>\n","</main>\r\n"];
  assert.deepEqual(sourceDiff(left,right), diffArrays(left,right));
  assert.deepEqual(compare(rows(950,"left"),rows(940,"right")), []);
  assert.deepEqual(compare([],rows(800,"new")), []);
  assert.deepEqual(compare(rows(800,"old"),[]), []);
});
