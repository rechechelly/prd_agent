import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const directory = await mkdtemp(path.join(tmpdir(), "papersail-formulas-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { createAgentTools } = await import("../server/agent/tools.mjs");
const { onlineWorkspace } = await import("../server/workspace/online-files.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

function fixture() {
  const workspace = onlineWorkspace([{ id:"root", type:"文档", title:"计划" }], "root");
  const tools = createAgentTools({ workspace, env:{ cwd:directory }, network:{} });
  return async (name, args, error) => {
    const result = await tools.find(tool => tool.name === name).execute(args);
    const text = result.output[0].text;
    assert.equal(result.isError, !!error, text);
    if (error) return assert.match(text, error);
    return JSON.parse(text);
  };
}

test("a workbook keeps cross-sheet formulas and searches consistent through rollback and retry", async () => {
  const call = fixture();
  const set = (sheet, ...cells) => ({ op:"set_cells", sheet, cells });
  const { id, content_version:base_version, sheets } = await call("write_online_table", {
    title:"订单", parent_id:null, operations:[
      { op:"rename_sheet", sheet:"Sheet1", name:"总计" },
      { op:"add_sheet", name:"明细" }, { op:"add_sheet", name:"单价" },
      set("单价", { cell:"A2", value:"算力券" }, { cell:"B2", value:10 }),
      set("明细", { cell:"A2", value:"算力券" }, { cell:"B2", value:2 }, { cell:"B3", value:3 }),
      { op:"fill_range", sheet:"明细", range:"C2:C3", formula:"=B2*'单价'!$B$2" },
      set("总计", { cell:"A1", formula:"=SUM('明细'!C2:C3)" }),
    ],
  });
  assert.deepEqual(sheets.map(s => s.name), ["总计", "明细", "单价"]);
  const read = () => call("read_online_table", { id, list:[
    { sheet:"总计", range:"A1:A2" }, { sheet:sheets[1].id, range:"C2:C3" }, { sheet:"单价", range:"B2" },
  ] });
  const before = await read();
  assert.equal(before[0].cells[0].value, 50);
  assert.deepEqual(before[1].cells.map(c => [c.content, c.value]), [["=B2*'单价'!$B$2", 20], ["=B3*'单价'!$B$2", 30]]);
  assert.equal(before[2].cells[0].content, 10);
  const query = { id, patterns:["算力券", "'单价'!$B$2", "SUM("], literal:true };
  const found = await call("grep_online_table", query);
  assert.equal(found.content_version, base_version);
  assert.deepEqual(found.results.map(r => r.count), [2, 2, 1]);
  assert.deepEqual(found.results[0].matches.map(m => m.name), ["明细", "单价"]);
  assert.deepEqual(found.results[1].matches.map(m => [m.sheet, m.address, m.content, m.value]), [
    [sheets[1].id, "C2", "=B2*'单价'!$B$2", 20],
    [sheets[1].id, "C3", "=B3*'单价'!$B$2", 30],
  ]);
  assert.equal(found.results[2].matches[0].value, 50);
  const scoped = await call("grep_online_table", { ...query, sheet:"明细" });
  assert.deepEqual(scoped.results.map(r => r.count), [1, 2, 0]);
  assert.deepEqual(scoped.results[1].matches.map(m => m.address), ["C2", "C3"]);

  const revise = divisor => ({ id, base_version, operations:[
    set("单价", { cell:"B2", value:12 }),
    set("总计", { cell:"A2", formula:"='明细'!C2/" + divisor }),
  ] });
  await call("edit_online_table", revise(0), /回滚.*总计!A2 #DIV\/0!.*明细.*原版本/);
  assert.deepEqual(await read(), before);
  assert.deepEqual(await call("grep_online_table", query), found);
  const saved = await call("edit_online_table", revise(2));
  const after = await read();
  assert.notEqual(saved.content_version, base_version);
  assert.ok(after.every(r => r.content_version === saved.content_version));
  assert.deepEqual(after[0].cells.map(c => c.value), [60, 12]);
  assert.deepEqual(after[1].cells.map(c => c.value), [24, 36]);
  const latest = await call("grep_online_table", query);
  assert.equal(latest.content_version, saved.content_version);
  assert.equal(latest.results[2].matches[0].value, 60);
  assert.equal(after[2].cells[0].content, 12);
});

test("document-only tools retry a formula fill while preserving manual cells and absolute references", async () => {
  const call = fixture();
  const { id, content_version:base_version } = await call("write_online_doc", {
    title:"核算", parent_id:null, content:"<p>报价</p>", operations:[
      { op:"create_table", headers:["数量", "单价", "金额"], rows:[["2","10",""], ["3","","99"], ["4","",""]] },
    ],
  });
  const table = "T1";
  const read = () => call("read_online_doc", { id, table, range:"A2:C4" });
  const before = await read();
  const fill = formula => ({ id, base_version, operations:[
    { op:"set_cells", table, cells:[{cell:"A2", value:5}] },
    { op:"fill_range", table, range:"C2:C4", formula, only_empty:true },
  ] });
  await call("edit_online_doc", fill("=A2/($B$2-10)"), /回滚.*2 个公式错误.*T1!C2 #DIV\/0!.*T1!C4 #DIV\/0!.*原版本/);
  assert.deepEqual(await read(), before);
  const saved = await call("edit_online_doc", fill("=A2*$B$2"));
  const after = await read();
  assert.notEqual(saved.content_version, base_version);
  assert.equal(after.content_version, saved.content_version);
  assert.deepEqual(after.cells.filter(c => c.address.startsWith("C")).map(c => [c.content, c.value]),
    [["=A2*$B$2", 50], [99, undefined], ["=A4*$B$2", 40]]);
});
