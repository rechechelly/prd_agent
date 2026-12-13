import assert from "node:assert/strict";
import test from "node:test";
import { clipCompletionFill, describeWritableRanges } from "../server/models/completion-scope.mjs";
import { cellAddress } from "../shared/table-cells.mjs";
import { isCompletionCell, writableCellWindow, workbookCompletionEdits } from "../shared/table-completion-context.mjs";
import { workbookFillBounds, workbookRange, workbookRangeUpdates } from "../shared/workbook.mjs";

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
