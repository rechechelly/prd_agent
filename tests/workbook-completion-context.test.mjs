import assert from "node:assert/strict";
import { test } from "node:test";
import { cellFimRequest, cellFimResult } from "../shared/fim-cells.mjs";
import {
  contextCellLimit, referenceLimits, sparseCellContext, workbookCompletionContext, workbookCompletionEdits,
} from "../shared/table-completion-context.mjs";
import { cellAddress } from "../shared/table-cells.mjs";
import { coordinate, MAX_COLS, MAX_ROWS } from "../shared/workbook-formulas.mjs";

test("sparse sampling matches a full priority sort, including ties, late headers and edge columns", () => {
  const columns = [1,2,3,25,26,27,28,51,52,53,701,702,703,704,705,MAX_COLS];
  const rows = [...Array.from({length:250},(_,i)=>i+1), MAX_ROWS];
  const data = rows.flatMap(row => columns.map(column => {
    const key = cellAddress(row,column);
    const value = (row+column)%100;
    const item = value === 0 ? {formula:"=0"} : value;
    return [key,item];
  }));
  for (const cursor of ["A1","AA124","AAA123","XFD1048576"]) {
    const focus = coordinate(cursor);
    const ranked = data.map(([key,item]) => {
      const {row,column} = coordinate(key);
      const dy = Math.abs(row-focus.row), dx = Math.abs(column-focus.column);
      const group = key === cursor ? 0 : row === 1 ? (dx < 8 ? 1 : 3) : dx < 8 && dy <= 2 ? 2 : 4;
      return {key,item,group,dy,dx,row,column};
    }).sort((a,b) => a.group-b.group || a.dy-b.dy || a.dx-b.dx || a.row-b.row || a.column-b.column);
    const cells = Object.fromEntries(ranked.slice(0,contextCellLimit).map(({key,item}) =>
      [key,item.formula ? {value:0,formula:item.formula} : {value:item}]));
    const expected = {cursor,cursorEmpty:false,cells,usedRange:"A1:XFD1048576",
      writable:{top:focus.row,bottom:MAX_ROWS,left:1,right:MAX_COLS},
      truncated:true,omittedCells:data.length-contextCellLimit};
    for (const order of [data,data.toReversed(),data.map((_,i)=>data[(i*65537)%data.length])]) {
      const actual = sparseCellContext(Object.fromEntries(order),cursor,()=>0);
      assert.equal(JSON.stringify(actual),JSON.stringify(expected));
    }
  }
  for (const invalid of ["XFE1","A1048577"]) assert.throws(() => sparseCellContext({[invalid]:1},"B2"),RangeError);
});

const active = () => ({id:"sales", name:"渠道汇总", cells:{
  A1:{value:"本月销售"}, A2:{value:"渠道"}, B2:{value:"金额"}, A3:{value:"广告"},
}});
const source = () => ({id:"private-id", name:"销售明细", cells:{
  A1:{value:"公司内部数据"}, B3:{value:"渠道"}, C3:{value:"金额"}, D3:{value:"客户名"},
  B4:{value:"广告"}, C4:{value:79}, D4:{value:"客户甲"}, C50000:{value:987654321},
}});
const snapshot = (sheets,cursor="B3",ranges=[]) =>
  workbookCompletionContext({sheets},"sales",cursor,ranges,id => {
    assert.equal(id,"sales","only active sheet formulas are evaluated");
    return 79;
  });

test("an unfinished formula can reference quoted sheet names and anchored ranges without scanning records", () => {
  const sheet = active(), detail = source();
  detail.name = "O'Brien 销售";
  detail.filterHeaderRow = 3;
  detail.filterRange = "B3:D50000";
  sheet.cells.B3 = {formula:"=SUMIFS('o''brien 销售'!$C$4:$C$50000;'O''Brien 销售'!$B$4:$B$50000;"};
  const reads = [];
  detail.cells = new Proxy(detail.cells,{
    ownKeys() { assert.fail("enumerated a reference sheet"); },
    get(target,key) { reads.push(key); return target[key]; },
  });
  const other = {id:"secret",name:"机密",get cells(){ assert.fail("read an unrelated sheet"); }};
  const context = snapshot([sheet,other,detail]);
  assert.deepEqual(context.referenceSheets,[{
    name:detail.name, filterRange:detail.filterRange, headers:{B3:"渠道",C3:"金额",D3:"客户名"},
    referencedRanges:["$C$4:$C$50000","$B$4:$B$50000"],
  }]);
  assert.deepEqual(reads,["B3","C3","D3"]);
  assert.doesNotMatch(JSON.stringify(context),/机密|客户甲|987654321|private-id/);
});

test("a unique source for a summary or lookup only contributes matching labels below title rows", () => {
  const sheet = active(), detail = source();
  const other = {id:"other",name:"财务",cells:{A1:{value:"账户"},B1:{value:"金额"},C1:{value:"备注"}}};
  const expected = [{name:detail.name,headers:{B3:"渠道",C3:"金额"}}];
  assert.deepEqual(snapshot([sheet,other,detail]).referenceSheets,expected);
  sheet.name = "Sheet1";
  assert.equal(snapshot([sheet,detail]).referenceSheets,undefined);
  for (const formula of ["=SUMIFS(", "=XLOOKUP(A3,"]) {
    sheet.cells.B3 = {formula};
    assert.deepEqual(snapshot([sheet,detail]).referenceSheets,expected);
    assert.equal(snapshot([sheet,detail,{...detail,id:"copy",name:"去年"}]).referenceSheets,undefined);
  }
  sheet.cells.B3 = {formula:"=SUMIFS(C3:C10,A3:A10,A3)"};
  assert.equal(snapshot([sheet,detail]).referenceSheets,undefined);
});

test("an explicit sheet prefix disambiguates similar sources before the first cell is typed", () => {
  const sheet = active(), detail = source();
  sheet.cells.B3 = {formula:"=SUMIFS('销售明细'!"};
  const context = snapshot([sheet,{...detail,id:"copy",name:"上月明细"},detail]);
  assert.deepEqual(context.referenceSheets,[{name:detail.name,headers:{B3:"渠道",C3:"金额"}}]);
});

test("ordinary cells, distant formulas, quoted text and external books do not expose local sheets", () => {
  const sheet = {...active(),name:"Sheet1"};
  const privateSheet = {id:"secret",name:"Records",get cells(){ assert.fail("read unrelated cells"); }};
  sheet.cells.B1 = {formula:"=Records!A1"};
  sheet.cells.B99 = {formula:'=IF(1,"Records!B2",0)'};
  sheet.cells.A100 = {formula:"=[External.xlsx]Records!B2"};
  assert.equal(snapshot([sheet,privateSheet],"B100").referenceSheets,undefined);
});

test("reference hints prioritize the cursor and bound both worksheet count and formula ranges", () => {
  const sheet = active();
  const sources = Array.from({length:10},(_,i)=>({...source(),id:"s"+i,name:"Data"+i}));
  sheet.cells.B3 = {formula:"=SUM(Data9!$B:$B,Data9!B1,Data9!B2,Data9!B3,Data9!B4,Data9!B5,Data9!B6)"};
  sheet.cells.B4 = {formula:"=SUM("+sources.map(s=>s.name+"!A1").join(",")+")"};
  const {referenceSheets} = snapshot([sheet,...sources]);
  assert.equal(referenceSheets.length,referenceLimits.sheets);
  assert.equal(referenceSheets[0].name,"Data9");
  assert.equal(referenceSheets[0].referencedRanges.length,referenceLimits.ranges);
  assert.equal(referenceSheets[0].referencedRanges[0],"$B:$B");
});

test("merged ranges prioritize the cursor even in a large selection and leave its bounds intact", () => {
  const sheet = active();
  sheet.merges = [...Array.from({length:80},(_,i)=>`B${i+4}:C${i+4}`),"Z3:AA3","B3:C3"];
  const context = snapshot([sheet],"B3",["B3:C9000"]);
  assert.equal(context.mergedRanges.length,referenceLimits.merges);
  assert.equal(context.mergedRanges[0],"B3:C3");
  assert.ok(!context.mergedRanges.includes("Z3:AA3"));
  assert.deepEqual(context.selectedRanges,[{top:3,bottom:9000,left:2,right:3}]);
  assert.deepEqual(snapshot([sheet]).mergedRanges,["B3:C3","B4:C4","B5:C5"]);
});

test("FIM forwards bounded hints and only accepts edits on the active worksheet", async () => {
  const sheet = active(), detail = source();
  sheet.merges = ["B3:C3"];
  const context = snapshot([sheet,detail],"B3",["B3:C3"]);
  const formula = "=SUMIF('销售明细'!$B:$B,A3,'销售明细'!$C:$C)";
  const request = ctx => cellFimRequest("报表",{workbookContext:ctx});
  const {prompt} = request(context);
  const data = JSON.parse(prompt.split("\n").at(-2));
  assert.match(prompt,/referenceSheets are read-only/);
  assert.deepEqual(data.referenceSheets,context.referenceSheets);
  assert.deepEqual(data.mergedRanges,["B3:C3"]);
  assert.deepEqual(data.writableRanges,["B3:C3"]);
  assert.equal(data.sheet,undefined);
  const suggest = map => cellFimResult({text:JSON.stringify(map)},{workbookContext:context});
  const reply = await suggest({B3:formula});
  assert.deepEqual(await workbookCompletionEdits(context,sheet.cells,reply),[{address:"B3",formula}]);
  await assert.rejects(suggest({[detail.name+"!B3"]:formula}));
  const extraData = request({...context,referenceSheets:[{...context.referenceSheets[0],cells:detail.cells}]});
  assert.equal(extraData.prompt,prompt);
  for (const extra of [
    {referenceSheets:[{name:"Other",headers:{A1:"a".repeat(referenceLimits.label+1)}}]},
    {referenceSheets:[{name:"Other",headers:{A1:"key"},referencedRanges:["XFE1"]}]},
    {mergedRanges:["B3:XFE4"]},
  ]) assert.throws(()=>request({...context,...extra}));
  for (const fields of [{},{value:10,formula},{series:{start:0,step:1},formula}]) {
    await assert.rejects(suggest({"B3:C3":fields}));
    await assert.rejects(suggest({B3:fields}));
  }
  const style = {bold:true};
  assert.deepEqual((await suggest({B3:{style}})).cellEdits,[{address:"B3",style}]);
  assert.deepEqual((await suggest({"B3:C3":{value:0,style}})).fills,[{range:"B3:C3",value:0,style}]);
});

test("a fill never overwrites cells omitted from the FIM budget",async () => {
  const cells = Object.fromEntries(Array.from({length:100},(_,i)=>["A"+(i+1),{value:"a".repeat(1000)}]));
  const context = {...sparseCellContext(cells,"A1"),sheet:"active"};
  assert.ok(context.truncated);
  assert.ok(!context.cells.A100);
  const input = {workbookContext:context};
  const request = cellFimRequest("样例",input);
  assert.ok(request.prompt.length < 8800);
  const reply = await cellFimResult({text:'"A1:A102":1'},input);
  const edits = await workbookCompletionEdits(context,cells,reply);
  assert.ok(!edits.some(e=>e.address==="A100"));
  assert.equal(edits.at(-1).address,"A102");
});
