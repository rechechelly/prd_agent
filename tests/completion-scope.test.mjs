import assert from "node:assert/strict";
import test from "node:test";
import { clipCompletionFill, describeWritableRanges } from "../shared/completion-scope.mjs";
import { cellFimRequest, cellFimResult } from "../shared/fim-cells.mjs";
import { cellAddress } from "../shared/table-cells.mjs";
import { sparseCellContext, isCompletionCell, writableCellWindow, workbookCompletionEdits } from "../shared/table-completion-context.mjs";
import { workbookFillBounds, workbookRange, workbookRangeUpdates } from "../shared/workbook.mjs";

function documentInput(cells,cursor="A2") {
  return {cellContext:{...sparseCellContext(cells,cursor),table:"T1"},table:{id:"T1",width:3,height:3},
    targets:[{key:cursor,text:cells[cursor] || ""}],cursor:{blockOffset:cells[cursor]?.length || 0}};
}

test("文档表格 FIM 展开相对公式，拒绝工具指令和不完整的结果", async () => {
  const input = documentInput({A2:"2026-12-16",B2:"3"});
  const request = cellFimRequest("收入",input);
  assert.doesNotMatch(JSON.stringify(request),/edit_online_|calculate_column|import_file|tool_calls/);
  const preview = (text, truncated=false) => cellFimResult({text,truncated},input);
  for (const text of ['{"operations":[]}', '"C2":{"calc":"product"}', '"C2":null', '"C2":"=B2*2","C2:C3":"=B2*3"',
      '"C1:C3":1', '"T2!C3":1', '"C2":{"value":1,"formula":"=1"}', '"C2":"unfinished'])
    await assert.rejects(preview(text));
  await assert.rejects(preview('{"C2":"=B2*2"}',true));
  for (const text of ['"C2:C3":"=B2*2"', '{"C2:C3":"=B2*2"}', '"C2":"=B2*2","C2:C3":"=B2*2"}']) {
    const result = await preview(text);
    assert.deepEqual(result.cellEdits.map(c => [c.target, c.formula]), [["C2","=B2*2"],["C3","=B3*2"]]);
  }
});

test("表头和多行数组必须精确匹配目标范围", async () => {
  const input = documentInput({},"A1");
  const run = async map => (await cellFimResult({text:JSON.stringify(map)},input)).cellEdits.map(c=>[c.target,c.value]);
  assert.deepEqual(await run({"A1:C1":["产品","用量","费用"]}),[["A1","产品"],["B1","用量"],["C1","费用"]]);
  assert.deepEqual(await run({"A1:A2":["产品","用量"]}),[["A1","产品"],["A2","用量"]]);
  assert.deepEqual(await run({"A1:B2":[[1,2],[3,4]]}),[["A1",1],["B1",2],["A2",3],["B2",4]]);
  for (const map of [{"A1:C1":[1,2]},{"A1:A2":[1,2,3]},{"A1:B2":[1,2,3,4]},{"A1:B1":[1,2],A1:1}])
    await assert.rejects(run(map));
});

test("光标、反向选区及多选区的模型可写范围与实际可写单元格一致", () => {
  for (const cursor of ["A1","C2","E7","F7"]) {
    for (const ranges of [[],[cursor],["A1:F7"],["A1:B2","D4:F7",cursor]]) {
      const context = {cursor,cells:{},writable:writableCellWindow(cursor,{height:7,width:6})};
      if (ranges.length) context.selectedRanges = ranges.map(workbookRange);
      const original = structuredClone(context);
      describeWritableRanges(context);
      const boxes = context.writableRanges.map(workbookRange);
      for (let r=1;r<=8;r++) for (let c=1;c<=7;c++) {
        const key = cellAddress(r,c);
        const expected = isCompletionCell(original,key);
        assert.equal(isCompletionCell(context,key),expected);
        assert.equal(boxes.some(b => r>=b.top && r<=b.bottom && c>=b.left && c<=b.right),expected);
      }
    }
  }
});

test("裁剪填充与按原始坐标展开后过滤一致，保留固定引用、数列、循环和样式", async () => {
  const context = {cursor:"E7",sheet:"bills",cells:{},writable:writableCellWindow("E7"),
    selectedRanges:["C6:F8","H9:I10"].map(workbookRange)};
  describeWritableRanges(context);
  for (const content of [
    {formula:"=B1*$H$1+C$2+$D3",style:{bold:true}},
    {series:{start:1.1,step:-0.1}},
    {series:{values:["甲","乙","丙"],axis:"column"}},
    {value:10,style:{italic:true}},
  ]) {
    const fill = {range:"C5:J11",only_empty:true,...content};
    const fills = clipCompletionFill(context,fill,workbookFillBounds(fill));
    const edits = await workbookCompletionEdits(context,{E7:{value:"\u00a0"},F7:{value:0},C8:{formula:"=1"}},
      {sheet:"bills",fills,cellEdits:[]});
    const expected = [...workbookRangeUpdates(fill)].filter(({address}) =>
      isCompletionCell(context,address) && !["C8","F7"].includes(address));
    assert.deepEqual(edits,expected);
  }
});

test("大范围裁剪保持紧凑，随后行仍可从 A 列填充", () => {
  const context = {cursor:"E7",writable:writableCellWindow("E7")};
  const fill = {range:"A7:H25006",formula:"=A2+$H$1"};
  assert.deepEqual(clipCompletionFill(context,fill,workbookFillBounds(fill)),[
    {range:"E7:H7",formula:"=E2+$H$1"},
    {range:"A8:H25006",formula:"=A3+$H$1"},
  ]);
});

test("补全保留模型提交的字面值与公式，避免按表前描述重算建议", async () => {
  const input = documentInput({A1:"数量",B1:"单价",C1:"金额",A2:"2",B2:"3"},"C2");
  input.table.leadIn = "金额=数量×单价。";
  for (const value of [7,"7","=A2*B2+1","—",false]) {
    const edits = await cellFimResult({text:JSON.stringify({C2:value})},input);
    const field = String(value).startsWith("=") ? "formula" : "value";
    assert.deepEqual(edits.cellEdits,[{target:"C2",old_text:"",[field]:value}]);
  }
});
