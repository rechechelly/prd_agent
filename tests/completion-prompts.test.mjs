import assert from "node:assert/strict";
import test from "node:test";
import { textFimRequest, textFimResult, fimWindow, relatedLines } from "../shared/fim-text.mjs";
import { cellFimRequest } from "../shared/fim-cells.mjs";

const input = {before:"应在 ",after:" 内退款。",cursor:{target:"L1",blockOffset:3},blockPath:"paragraph"};
test("FIM keeps the two halves of prose intact, using only bounded context and text fields", () => {
  const data = {...input, structure:{currentHeading:"时效",nextHeading:"退款条件",itemIndex:2},
    recentEdits:[{deleted:true,after:"删除内容"},{before:"旧名称",after:"7 个工作日"}],
    referenceTables:[{id:"T1",cells:{A1:"权益",B1:"不发送".repeat(200)}}],
    doc:"secret-id",images:[{data:"image bytes"}],previous:[{new_text:"5 天"}]};
  const req = textFimRequest("退款",data);
  assert.ok(req.prompt.endsWith(input.before));
  assert.equal(req.suffix,input.after);
  assert.deepEqual(req.stop,["\n"]);
  assert.match(req.prompt,/时效.*退款条件.*权益.*7 个工作日.*5 天/);
  assert.doesNotMatch(req.prompt,/删除内容|旧名称|secret-id|image bytes|不发送|edit_online/);
  assert.equal(req.max_tokens,72);
  const manual = textFimRequest("退款",{...data,trigger:"manual"});
  assert.equal(manual.max_tokens,240);
  assert.equal(manual.stop,undefined);
  assert.deepEqual(textFimResult({text:"5 天"},data),{changes:[]});
  assert.deepEqual(textFimResult({text:"完成。然后",truncated:true},data).changes[0].new_text,"完成。");
});

test("text budgets preserve complete unicode characters, indentation and adjacent tokens", () => {
  for (const tail of [false,true]) {
    for (const budget of [0,1,2,10,1024]) {
      const text = fimWindow("𠮷😀文".repeat(3000),budget,tail);
      assert.ok(text.isWellFormed());
      assert.ok(text.length<=budget);
    }
  }
  const req = textFimRequest("page",{...input,codeLanguage:"html",before:"x".repeat(30000)+"\n    ",after:"</p>"+"y".repeat(30000)});
  assert.ok(req.prompt.endsWith("\n    "));
  assert.ok(req.suffix.startsWith("</p>"));
  assert.ok(req.prompt.length<5100);
  assert.ok(req.suffix.length<1700);
});

test("rank definitions and matching fields without copying stale secrets or unrelated lines", () => {
  const source = ["function saveDraft() {}", "unrelated", "const api_key = 'saveDraft'", "https://app.invalid?q=saveDraft", "saveDraft()"];
  assert.deepEqual(relatedLines(source,"call saveDraft()","",true),["function saveDraft() {}"]);
  assert.deepEqual(relatedLines(["function irrelevant() {}", "const example = false", "const saveDraft = () => {}",
    '{"apiKey":"saveDraft"}'], "function saveDraft(","",true),["const saveDraft = () => {}"]);
  assert.deepEqual(relatedLines(["const foo = 1;", "function saveDraft() {}"],"const ","",true),[]);
  assert.deepEqual(relatedLines(["退款说明","订单支付说明","会员订单退款时间 3 天"],"订单退款：","",false),
    ["会员订单退款时间 3 天"]);
});

test("document cells and worksheets use identical FIM fields, without sheet or file IDs", () => {
  const context = {cursor:"B2",cells:{A1:{value:"数量"}, B1:{value:"合计"}, B3:{formula:"=A3*2",value:6}}};
  const doc = {cellContext:{...context,table:"T1"},table:{height:4,width:4}};
  const sheet = {workbookContext:{...context,sheet:"sheet-private",sheetName:"统计"}};
  for (const item of [doc,sheet]) {
    const req = cellFimRequest("标题",{...item,trigger:"manual",doc:"private-id"});
    assert.deepEqual(Object.keys(req).sort(),["max_tokens","prompt","stop","suffix","temperature"]);
    assert.match(req.prompt,/"cursor":"B2".*"B3":"=A3\*2"/);
    assert.doesNotMatch(req.prompt,/sheet-private|private-id|edit_online_|tool_choice/);
    assert.equal(req.suffix,"}\n");
  }
});
