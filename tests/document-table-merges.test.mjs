import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const directory = await mkdtemp(path.join(tmpdir(), "xuye-document-table-merges-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
after(async () => {
  db.close();
  await rm(directory, {recursive:true,force:true});
});
const { readDocumentTables, editDocumentTables } = await import("../server/agent/document-tables.mjs");
const { onlineWorkspace } = await import("../server/workspace/online-files.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
const { onlineTableTool } = await import("../server/agent/table-tool.mjs");
const { cellSelectionScope } = await import("../server/agent/cell-selection.mjs");

const table = "T1";
const read = (html,range) => readDocumentTables(html,{table,range});
const edit = (html,...ops) => editDocumentTables(html,ops.map(op => ({table,...op}))).html;
const image = "xuye-image:" + "a".repeat(64);
const outside = "<td data-raw='keep'>&#x6b;</td>";
const rich = `<p>before</p><table><tbody><tr><td colwidth="60"><p><strong>North</strong></p></td><td colwidth="90"><p>South</p></td>${outside}</tr>
<tr><td><p><img src="${image}" alt="map"></p></td><td><p></p></td><td data-formula="=C3*2">18</td></tr>
<tr><td><p></p></td><td><p></p></td><td>9</td></tr></tbody></table><p>after</p>`;

test("merge and unmerge rich cells using logical coordinates within one batch", () => {
  const merged = edit(rich,{op:"merge_cells",range:"A1:B2"});
  assert.deepEqual(readDocumentTables(merged).tables[0].merges,["A1:B2"]);
  assert.deepEqual(read(merged,"C1:C3").merges,[]);
  const part = read(merged,"B2:C2");
  assert.deepEqual(part.merges,["A1:B2"]);
  assert.deepEqual(part.cells.map(c => c.address),["A1","C2"]);
  assert.deepEqual(part.cells[0].images,[{image_index:1,image_id:image,alt:"map"}]);
  assert.equal(part.cells[0].rowspan,2);
  assert.equal(part.cells[0].colspan,2);
  assert.equal(part.cells[1].value,18);
  assert.match(merged,/<p><strong>North<\/strong><\/p><p>South<\/p>/);
  assert.match(merged,/colwidth="60,90"/);
  assert.ok(merged.includes(outside));
  const split = edit(rich,{op:"merge_cells",range:"A1:B2"},{op:"unmerge_cells",range:"B2"});
  assert.ok(split.includes(outside));
  assert.ok(split.startsWith("<p>before</p>"));
  assert.ok(split.endsWith("<p>after</p>"));
  assert.deepEqual(read(split).merges,[]);
  const restored = read(split,"A1:B2").cells;
  assert.match(restored[0].content,/North[\s\S]*South/);
  assert.equal(restored[0].images[0].image_id,image);
  assert.deepEqual(restored.slice(1).map(c => [c.address,c.content]),[["B1",null],["A2",null],["B2",null]]);
  assert.match(split,/<td colwidth="90"><p><\/p><\/td>/);
});

test("read imported row-group spans and unmerge multiple complete rectangles", () => {
  const imported = "<table><thead><tr><th>h1</th><th>h2</th><th>h3</th></tr></thead><tbody>" +
    "<tr><td rowspan='0'><p>X</p></td><td colspan='2'>Y</td></tr><tr><td></td><td>Z</td></tr></tbody></table>";
  assert.deepEqual(read(imported).merges,["A2:A3","B2:C2"]);
  assert.deepEqual(read(imported,"A3").cells.map(c => c.address),["A2"]);
  assert.throws(() => edit(imported,{op:"merge_cells",range:"A1:C2"}),/分区/);
  assert.throws(() => edit(imported,{op:"merge_cells",range:"B2:B3"}),/完整/);
  assert.throws(() => edit(imported,{op:"unmerge_cells",range:"A2:B2"}),/完整/);
  assert.throws(() => edit(imported,{op:"unmerge_cells",range:"D5"}),/超出/);
  const split = edit(imported,{op:"unmerge_cells",range:"A2:C3"});
  assert.deepEqual(read(split).merges,[]);
  assert.deepEqual(read(split,"A2:C3").cells.map(c => c.content),["X","Y",null,null,null,"Z"]);
  const merged = edit(imported,{op:"merge_cells",range:"A2:C3"});
  assert.deepEqual(read(merged,"C3").merges,["A2:C3"]);
});

test("summary caps merge metadata while a range read includes every intersecting rectangle", () => {
  const html = "<table>" + Array.from({length:55},(_,i) => "<tr><td colspan='2'>" + i + "</td></tr>").join("") + "</table>";
  const summary = read(html);
  assert.equal(summary.merge_count,55);
  assert.equal(summary.merges_truncated,true);
  assert.equal(summary.merges[0],"A1:B1");
  assert.ok(summary.merges.length < 55);
  const slice = read(html,"B1:B55");
  assert.equal(slice.merges.length,55);
  assert.equal(slice.merges.at(-1),"A55:B55");
  assert.equal(slice.cells.at(-1).address,"A55");
});

test("formula fills, structural edits, and existing merge/split forms keep logical coordinates", () => {
  const merged = edit(rich,{op:"merge_cells",cell:"A1",end:"B2"});
  assert.throws(() => edit(merged,{op:"set_cells",cells:[{cell:"B2",value:"wrong"}]}),/左上角/);
  assert.throws(() => edit(merged,{op:"fill_range",range:"B2:C2",value:"wrong"}),/合并格/);
  const updated = edit(merged,
    {op:"fill_range",range:"C2:C3",formula:"=ROW()*5"},
    {op:"insert_columns",cell:"C1",side:"before"},
    {op:"insert_rows",cell:"D1",side:"after"});
  assert.deepEqual(read(updated).merges,["A1:B3"]);
  assert.deepEqual(read(updated,"D3:D4").cells.map(c => [c.content,c.value]),[["=ROW()*5",15],["=ROW()*5",20]]);
  const split = edit(updated,{op:"split_cell",cell:"A1"});
  assert.deepEqual(read(split,"B2").cells.map(c => [c.address,c.content]),[["B2",null]]);
});

test("full document and selected-cell tool writes use the read version and fail atomically", async () => {
  const doc = {id:"doc",type:"文档",title:"Table",html:"<table><tr><td>A</td><td>B</td><td>C</td></tr></table>"};
  const space = onlineWorkspace([doc],doc.id);
  const base = space.read({id:doc.id,view:"tables"}).content_version;
  const operations = [{op:"merge_cells",table,range:"A1:B1"}];
  const full = onlineFileTools(space).find(tool => tool.name === "edit_online_doc");
  const write = (tool,ops,version = base) => tool.execute({id:doc.id,base_version:version,operations:ops});
  const failed = await write(full,[...operations,{op:"unmerge_cells",table,range:"Z9"}]);
  assert.equal(failed.isError,true);
  assert.equal(space.target(doc.id).html,doc.html);
  const scope = cellSelectionScope({id:doc.id,tableIndex:0,cells:[
    {address:"A1",row:0,column:0,sample:"A"},{address:"B1",row:0,column:1,sample:"B"}]},doc.html);
  const scoped = onlineTableTool(space,scope);
  const outsideSelection = await write(scoped,[{op:"merge_cells",table,range:"B1:C1"}]);
  assert.equal(outsideSelection.isError,true);
  assert.equal(space.target(doc.id).html,doc.html);
  const result = await write(scoped,operations);
  assert.equal(result.isError,false,result.output[0].text);
  const version = JSON.parse(result.output[0].text).content_version;
  assert.deepEqual(space.read({id:doc.id,table,range:"B1"}).merges,["A1:B1"]);
  const stale = await write(full,[{op:"unmerge_cells",table,range:"B1"}]);
  assert.equal(stale.isError,true);
  assert.match(stale.output[0].text,/版本已变化/);
  const split = await write(scoped,[{op:"unmerge_cells",table,range:"B1"}],version);
  assert.equal(split.isError,false,split.output[0].text);
  assert.deepEqual(space.read({id:doc.id,table,range:"A1:C1"}).cells.map(c => c.content),["A\nB",null,"C"]);
});

test("repeated merge and unmerge operations keep a document's original HTML byte-for-byte", () => {
  const html = "<table><tr><td colspan='2'>A</td><td>&#66;</td></tr></table>";
  assert.equal(edit(html, {op:"merge_cells", range:"A1:B1"}, {op:"unmerge_cells", range:"C1"}), html);
});

test("only_empty fills around merged document cells without counting their covered positions as blanks", () => {
  const base = "<table><tr><td colspan='2'>保留</td><td></td></tr></table>";
  const filled = edit(base,{op:"fill_range",range:"A1:C1",series:{start:1,step:1},only_empty:true});
  assert.deepEqual(read(filled,"A1:C1").cells.map(cell => cell.content),["保留",3]);
  assert.deepEqual(read(filled).merges,["A1:B1"]);
});
