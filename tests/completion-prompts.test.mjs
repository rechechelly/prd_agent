import assert from "node:assert/strict";
import test from "node:test";
import { codeCompletionPrompt } from "../server/models/code-completion.mjs";
import { proseCompletionPrompt } from "../server/models/prose-completion.mjs";
import { documentTableMessages, worksheetMessages } from "../server/models/table-completion-prompts.mjs";

test("completion modes keep English instructions separate from file content and trigger-specific context", () => {
  const cellContext = {table:"T2",leadIn:"按合同单价计算",cursor:"B2",caret:{left:"需要",right:"天"}};
  const workbookContext = {sheet:"main",sheetName:"汇总",cursor:"B2",referenceSheets:[{name:"明细",headers:{A1:"单价"}}]};
  const systems = [];
  for (const trigger of ["auto","manual"]) {
    const input = {trigger,doc:"file",targets:[{key:"L1",text:"天"}]};
    const prose = proseCompletionPrompt({...input,cursorAt:"middle"},{structured:false});
    const source = codeCompletionPrompt({...input,codeLanguage:"html",before:"<style>"});
    const embedded = documentTableMessages("需求",{...input,cellContext});
    const book = worksheetMessages("报价",{...input,workbookContext},workbookContext);
    const prompts = [prose,source,embedded[0].content,book[0].content];
    assert.deepEqual(JSON.parse(embedded[1].content).cellContext,cellContext);
    assert.deepEqual(JSON.parse(book[1].content).cellContext,workbookContext);
    assert.match(prose,/Call edit_online_doc exactly once/);
    assert.match(source,/Call edit_online_html exactly once/);
    assert.match(embedded[0].content,/Call edit_online_doc once/);
    assert.match(book[0].content,/Call edit_online_table once/);
    assert.match(prose,/cursorLine/);
    assert.match(source,/CSS/);
    assert.match(embedded[0].content,/caret.left/);
    assert.match(book[0].content,/referenceSheets/);
    assert.doesNotMatch(embedded[0].content,/referenceSheets/);
    assert.doesNotMatch(book[0].content,/leadIn/);
    for (const prompt of prompts) {
      assert.match(prompt,trigger === "manual" ? /Double Tab/ : /Typing/);
      assert.doesNotMatch(prompt,/\p{Script=Han}/u);
    }
    systems.push(...prompts);
  }
  assert.equal(new Set(systems).size,8);
});
