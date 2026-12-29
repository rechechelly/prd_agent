import assert from "node:assert/strict";
import test from "node:test";
import { clipCompletionFill, describeWritableRanges } from "../server/models/completion-scope.mjs";
import { documentCompletionTools, documentToolChanges } from "../server/models/document-completion-tools.mjs";
import { cellAddress } from "../shared/table-cells.mjs";
import { isCompletionCell, writableCellWindow, workbookCompletionEdits } from "../shared/table-completion-context.mjs";
import { workbookFillBounds, workbookRange, workbookRangeUpdates } from "../shared/workbook.mjs";

test("文档表格补全用公式填充和日期格式化，拒绝已移除的操作", () => {
  const table = "T1", cells = { A2: "2026-12-16", B2: "3", C2: "", C3: "" };
  const input = {
    doc: "doc",
    targets: Object.entries(cells).map(([key, text]) => ({ key, text })),
    table: { id: table, width: 3, height: 3, cells },
    cellContext: { table, cursor: "A2", cells, writable: writableCellWindow("A2") },
  };
  const tools = documentCompletionTools(input);
  assert.deepEqual(tools.map(t => t.function.name), ["edit_online_doc"]);
  assert.doesNotMatch(JSON.stringify(tools), /calculate_column|query_to_sheet|"calc"|assertions|return_ranges/);
  const preview = (operations, name = "edit_online_doc") => documentToolChanges([{ type: "function", function: {
    name, arguments: JSON.stringify({ id: input.doc, operations }),
  } }], input);
  const fill = { op: "fill_range", table, range: "C2:C3", formula: "=B2*2" };
  assert.throws(() => preview([fill], "edit_online_table"), /无效的补全工具/);
  assert.throws(() => preview([fill, { op: "calculate_column", table, column: "C",
    calc: { op: "product", refs: ["B", 2] } }]), /补全参数/);
  assert.throws(() => preview([{ op: "set_cells", table, cells: [
    { cell: "C2", calc: { op: "product", refs: ["B2", 2] } },
  ] }]), /补全参数/);
  const result = preview([fill, { op: "format_dates", table, column: "A", format: "YYYY-MM" }]);
  assert.deepEqual(result.changes.map(c => [c.target, c.format]), [["A", "YYYY-MM"]]);
  assert.deepEqual(result.cellEdits.map(c => [c.target, c.formula]), [["C2", "=B2*2"], ["C3", "=B3*2"]]);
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
  const { completionReply } = await import("../server/models/completion-output.mjs");
  const cells = {A1:"数量",B1:"单价",C1:"金额",A2:"2",B2:"3",C2:""};
  const table = {id:"T1",height:2,width:3,cells,leadIn:"金额=数量×单价。"};
  const targets = [{key:"C2",text:""}, {key:"pAfter",text:"总计：",append:true}];
  const input = {doc:"test", documentLayout:true, table, targets};
  for (const new_text of ["7","=A2*B2+1","—"]) {
    const edits = [{target:"C2",old_text:"",new_text},{target:"pAfter",old_text:"",new_text:"7 元"}];
    assert.deepEqual(completionReply(edits,input,targets,table).changes,edits);
  }
});
