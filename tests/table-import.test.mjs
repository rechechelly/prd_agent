import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import JSZip from "jszip";
import { createWorkbook } from "../shared/workbook.mjs";
import { replayWorkbookEdit } from "../shared/workbook-review.mjs";

const XLSX = createRequire(new URL("../server/package.json", import.meta.url))("xlsx");
const directory = await mkdtemp(path.join(tmpdir(), "papersail-import-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { onlineWorkspace } = await import("../server/workspace/online-files.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
const { onlineTableTool } = await import("../server/agent/table-tool.mjs");
const { cellSelectionScope } = await import("../server/agent/cell-selection.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

const csv = '\uFEFFID,金额,备注,成功\r\n001,12.5,"第一行,第二行\n""测试""",TRUE\r\n123456789012345678,0,=1+2,FALSE\r\n';
const doc = {id:"doc", title:"报告", type:"文档", html:"<p>开头</p><table><tr><td><p>保留</p></td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table><p>结尾</p>"};
const sheet = "Sheet1";
const table = "T1";
const fromCsv = {op:"import_file", path:"data.csv"};
const create = {parent_id:null, title:"报表", type:"spreadsheet"};
function fixture(files = {}) {
  const workbook = createWorkbook();
  workbook.sheets[0].cells = { A1:{value:"old"}, B2:{value:3,style:{bold:true}}, C2:{value:5} };
  const sources = {"data.csv":Buffer.from(csv), ...files};
  const workspace = onlineWorkspace([doc, {id:"book", type:"表格", title:"数据", workbook}], "book", null, {
    async readImportFile(name) {
      if (!Object.hasOwn(sources, name)) throw Error("不支持的文件路径");
      return sources[name];
    },
  });
  const [write] = onlineFileTools(workspace);
  return {
    sources, workspace,
    edit: (id, operations, options = {}, scope) => onlineTableTool(workspace, scope).execute({
      id, base_version:workspace.read({id}).content_version, operations, ...options,
    }),
    write: args => write.execute(args),
  };
}
function ok(response) {
  assert.equal(response.isError, false, response.output[0].text);
  return JSON.parse(response.output[0].text);
}
function fails(response, pattern) {
  assert.equal(response.isError, true, response.output[0].text);
  assert.match(response.output[0].text, pattern);
}
function excel(bookType) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["默认"]]), "首页");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["ID","日期","实付","合计"], ["003", { t:"n", v:45660, z:"yyyy-mm-dd" }, 5, { t:"n", f:"C2*2", v:10 }],
    ["004", "待定", 10, { t:"n", f:"C3*2" }],
  ]), "销售 数据");
  return XLSX.write(book,{type:"buffer",bookType});
}

test("CSV loads typed values, quotes and exact IDs in an atomic workbook import with formulas and replay", async () => {
  const { workspace, sources, edit } = fixture();
  const base = workspace.target("book").workbook;
  const result = ok(await edit("book", [{...fromCsv,sheet},
    {op:"set_cells",sheet,cells:[{cell:"B4",formula:"=SUM(B2:B3)"}]}],
    { assertions:[{sheet,formula:"=B4=12.5"}],return_ranges:[{sheet,range:"B4"}] }));
  assert.equal(result.results[0].value, 12.5);
  assert.deepEqual(result.reports, [{op:"import_file",sheet,range:"A1:D3",rows:3,columns:4}]);
  const next = workspace.target("book").workbook;
  const { cells } = next.sheets[0];
  assert.equal(cells.A2.value, "001");
  assert.equal(cells.A3.value, "123456789012345678");
  assert.deepEqual(cells.B2, {value:12.5,style:{bold:true}});
  assert.equal(cells.B3.value, 0);
  assert.equal(cells.C2.value, '第一行,第二行\n"测试"');
  assert.deepEqual(cells.C3,{value:"=1+2"});
  assert.equal(cells.D2.value, true);
  assert.equal(cells.D3.value, false);
  delete sources["data.csv"];
  const change = workspace.deliveryChanges[0].workbookEdit;
  assert.ok(!JSON.stringify(change).includes("data.csv"));
  assert.deepEqual(replayWorkbookEdit(base, change),next);
});

test("create workbook with xls and xlsx first sheet, named ranges, data-only formulas and a formula assertion", async () => {
  for (const type of ["xls","xlsx"]) {
    const path = "report." + type;
    const {workspace, write} = fixture({[path]:excel(type)});
    const operation = {op:"import_file",sheet,path};
    const result = ok(await write({...create,operations:[operation,
      {op:"add_sheet",name:"统计"},
      {...operation,sheet:"统计",source_sheet:"销售 数据",source_range:"A2:D2",cell:"B3"},
    ],assertions:[{sheet:"统计",formula:"=E3=10"}]}));
    const book = workspace.target(result.id).workbook;
    assert.equal(book.sheets[0].cells.A1.value,"默认");
    assert.deepEqual(book.sheets[1].cells,{B3:{value:"003"},C3:{value:"2025-01-03"},D3:{value:5},E3:{value:10}});
    assert.deepEqual(replayWorkbookEdit(createWorkbook(),workspace.deliveryFiles[0].workbookEdit), book);
  }
});

test("document import expands at the bottom and right, preserves content, recalculates formulas, and appends new escaped typed data", async () => {
  const {workspace,edit} = fixture({"r.xlsx":excel("xlsx"),"markup.tsv":Buffer.from('编号\t备注\n001\t<script>hi</script>\n')});
  const result = ok(await edit("doc", [
    {op:"import_file",table,path:"r.xlsx",source_sheet:"销售 数据",source_range:"A1:D2",cell:"B2"},
    {op:"set_cells",table,cells:[{cell:"A3",formula:"=D3+E3"}]},
    {op:"import_file",table:"new",path:"markup.tsv"},
  ],{return_ranges:[{table,range:"A3:E3"}]}));
  assert.deepEqual(result.results.map(item => item.value), [15,"003","2025-01-03",5,10]);
  assert.equal(result.operations[0].range, "B2:E3");
  const html = workspace.target("doc").html;
  assert.ok(html.startsWith("<p>开头</p>"));
  assert.ok(html.includes("<td><p>保留</p></td>"));
  assert.ok(html.includes("<p>结尾</p><table><tbody><tr><th"));
  assert.ok(!html.includes("<script>"));
  assert.deepEqual(workspace.read({id:"doc",table:"T2",range:"A2:B2"}).cells.map(c=>c.value),["001","<script>hi</script>"]);
});

test("partial selectors, invalid paths, malformed files, missing Excel cache, merges and failed checks roll back every operation",async () => {
  const {workspace,edit,write} = fixture({"r.xlsx":excel("xlsx"),"broken.csv":Buffer.from('a,"b'),"fake.xlsx":Buffer.from("xx")});
  const item = {...fromCsv, sheet};
  const move = {op:"insert_columns",sheet,at:1};
  for (const [op,reason] of [
    [{...item,path:"missing.csv"}, /文件路径/],
    [{...item,path:"broken.csv"}, /引号/],
    [{...item,path:"r.json"}, /CSV/],
    [{...item,source_sheet:"wrong"}, /source_sheet/],
    [{...item,source_range:"A1:Z2"}, /超出/],
    [{...item,source_range:"A1:C100000"}, /20 万/],
    [{...item,path:"fake.xlsx"}, /扩展名/],
    [{...item,path:"r.xlsx",source_sheet:"未知"}, /可选工作表/],
    [{...item,path:"r.xlsx",source_sheet:"销售 数据"}, /缓存/],
  ]) fails(await edit("book",[move, op]),reason);
  fails(await edit("book",[move,{op:"merge_cells",sheet,range:"A2:A3"},item]),/合并格/);
  fails(await edit("book",[item],{assertions:[{sheet,formula:"=FALSE()"}]}),/回滚/);
  fails(await edit("doc",[{...fromCsv,table},{op:"set_cells",table,cells:[{cell:"A1",formula:"=1/0"}]}]),/回滚/);
  fails(await edit("doc",[{op:"merge_cells",table,range:"A1:B1"},{...fromCsv,table,source_range:"A1"}]),/合并格/);
  fails(await write({list:[{...create,operations:[item]},{...create,title:"其他",operations:[{...item,path:"missing.csv"}]}]}),/第 2 项/);
  assert.deepEqual(workspace.entries,[]);
  assert.deepEqual(workspace.changes,[]);
  assert.equal(workspace.target("doc").html,doc.html);
});

test("document selection imports may not expand or overwrite neighboring cells",async () => {
  const {workspace,edit} = fixture();
  const scope = cellSelectionScope({id:doc.id,tableIndex:0,cells:[{address:"B2",row:1,column:1,sample:"D"}]},doc.html);
  fails(await edit("doc",[{...fromCsv,table,cell:"B2",source_range:"B2:C2"}],{},scope),/未选中|超出/);
  assert.deepEqual(workspace.changes,[]);
  ok(await edit("doc",[{...fromCsv,table,cell:"B2",source_range:"B2"}],{},scope));
  assert.equal(workspace.read({id:"doc",table,range:"B2"}).cells[0].value,12.5);
  assert.equal(workspace.read({id:"doc",table,range:"A2"}).cells[0].value,"C");
});

test("an import cannot overwrite a newer workbook revision made while parsing", async () => {
  const {workspace,edit} = fixture();
  const originalRead = workspace.readImportFile;
  workspace.readImportFile = async name => {
    ok(await edit("book",[{op:"set_cells",sheet,cells:[{cell:"A1",value:"newer"}]}]));
    return originalRead(name);
  };
  fails(await edit("book",[{...fromCsv,sheet}]),/版本已变化/);
  assert.equal(workspace.target("book").workbook.sheets[0].cells.A1.value,"newer");
});

test("large CSV supports more than 2,000 cells in one operation, clears blanks, and returns a small receipt", async () => {
  const csv = Array.from({length:30000},(_, index) => [index+1,index ? 7 : "", ""].join(",")).join("\n");
  const {workspace,edit} = fixture({"big.csv":Buffer.from(csv)});
  const response = await edit("book", [{...fromCsv,path:"big.csv",sheet,cell:"A2"},
    {op:"set_cells",sheet,cells:[{cell:"D1",formula:"=SUM(B2:B30001)"}]}],{return_ranges:[{sheet,range:"D1"}]});
  const result = ok(response);
  assert.equal(result.results[0].value, 7*29999);
  assert.equal(result.reports[0].range,"A2:C30001");
  assert.ok(response.output[0].text.length < 1000);
  const {cells} = workspace.target("book").workbook.sheets[0];
  assert.deepEqual(cells.B2,{style:{bold:true}});
  assert.equal(cells.C2,undefined);
  assert.equal(cells.A30001.value,30000);
});

test("new tables can be verified in the creating call by their final table numbers", async () => {
  const {workspace,edit,write} = fixture({"report.csv":Buffer.from("ID,金额\na,12\nb,18")});
  const {id} = ok(await write({parent_id:null, type:"document", title:"空文档"}));
  const append = {op:"import_file",table:"new",path:"report.csv",cell:"A1"};
  const checks = {return_ranges:[{table:"T1",range:"A1:B3"}]};
  fails(await edit(id,[append],{...checks,assertions:[{table:"T1",formula:"=SUM(B2:B3)=31"}]}),/回滚/);
  assert.equal(workspace.read({id,view:"tables"}).table_count,0);
  const result = ok(await edit(id,[append],{...checks,assertions:[{table:"T1",formula:"=SUM(B2:B3)=30"}]}));
  assert.equal(result.operations[0].table,"T1");
  assert.deepEqual(result.results.map(r=>r.value),["ID","金额","a",12,"b",18]);
  const mixed = ok(await edit("doc",[
    append,
    {op:"create_table",headers:["首表"],anchor:"T1",side:"before"},
    {op:"set_cells",table:"T1",cells:[{cell:"A1",value:"旧表改动"}]},
    append,
  ],{return_ranges:["T1","T2","T3","T4"].map(table=>({table,range:"A1"}))}));
  assert.deepEqual(mixed.results.map(r=>r.value),["首表","旧表改动","ID","ID"]);
  assert.deepEqual(mixed.operations.map(r=>r.table),["T3","T1","T1","T4"]);
  assert.deepEqual(workspace.read({id:"doc",view:"tables"}).tables.map(t=>t.headers[0]),["首表","旧表改动","ID","ID"]);
});

test("table:new in checks resolves a single creation, never guesses or duplicates the sheet", async () => {
  const {workspace,edit} = fixture({"report.csv":Buffer.from("ID,金额\na,12\nb,18")});
  const append = {op:"import_file",table:"new",path:"report.csv"};
  const checks = {
    return_ranges:[{table:"new",range:"A1:B3"}],
    assertions:[{table:"new",formula:"=SUM(B2:B3)=30"},{table:"T2",formula:"=B2=12"}],
  };
  fails(await edit("doc",[append,append],checks),/只新建一张表/);
  fails(await edit("doc",[{...append,table:"T1"}],checks),/只新建一张表/);
  assert.deepEqual(workspace.changes,[]);
  const result = ok(await edit("doc",[append],checks));
  assert.equal(result.calculation.assertions_passed,2);
  assert.equal(result.operations[0].table,"T2");
  assert.ok(result.results.every(item => item.table === "T2"));
  assert.deepEqual(result.results.map(item => item.value),["ID","金额","a",12,"b",18]);
});

test("an empty XLSX formula cache from Python is not imported as a calculated zero", async () => {
  const zip = await JSZip.loadAsync(excel("xlsx"));
  const part = "xl/worksheets/sheet2.xml";
  const original = await zip.file(part).async("string");
  const sheetXml = original.replace(/<c r="D3"[^>]*>.*?<\/c>/, '<c r="D3"><f>C3*2</f><v></v></c>')
    .replace(/<c r="D2"[^>]*>.*?<\/c>/, '<c r="D2"><f>C2-C2</f><v>0</v></c>');
  zip.file(part, sheetXml);
  const {edit,workspace} = fixture({"report.xlsx":await zip.generateAsync({type:"nodebuffer"})});
  const item = {op:"import_file",sheet,path:"report.xlsx",source_sheet:"销售 数据"};
  fails(await edit("book",[item]),/D3.*缓存/);
  assert.deepEqual(workspace.changes,[]);
  ok(await edit("book",[{...item,source_range:"D2"}]));
  assert.deepEqual(workspace.target("book").workbook.sheets[0].cells.A1,{value:0});
});
