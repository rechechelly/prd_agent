import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { replayWorkbookEdit } from "../shared/workbook-review.mjs";

const directory = await mkdtemp(path.join(tmpdir(), "xuye-query-"));
process.env.XUYE_DATA = directory;
const { db } = await import("../server/storage.mjs");
const { onlineWorkspace } = await import("../server/workspace/online-files.mjs");
const { onlineFileTools } = await import("../server/workspace/file-tools.mjs");
const { onlineTableTool } = await import("../server/agent/table-tool.mjs");
after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

const book = (id, ...sheets) => ({ id, title: id, type: "表格", workbook: { sheets } });
const tab = (name, cells) => ({ id: name, name, cells });
const cell = value => ({ value });
function setup(...files) {
  const workspace = onlineWorkspace(files, files[0].id);
  const readTool = onlineFileTools(workspace).find(t => t.name === "read_online_file");
  const editTool = onlineTableTool(workspace);
  async function call(tool, args) {
    const result = await tool.execute(args);
    if (result.isError) throw Error(result.output[0].text);
    return JSON.parse(result.output[0].text);
  }
  return { workspace, read: args => call(readTool, args), edit: args => call(editTool, args) };
}

// Independent integer oracle: amounts are in thousandths, and half a cent rounds up.
const roundedRatio = (n, d) => (2n * n + d) / (2n * d);
const cents = mills => roundedRatio(mills, 10n);
const displayCents = n => Number(n) / 100;
const percent = (n, d) => displayCents(roundedRatio(n * 10000n, d));
const code = n => "S" + String(n).padStart(5, "0");

test("45,000 detail rows join 6,001 suppliers, rank by exact or rounded spend, and write every group", async () => {
  const count = 6001, lines = 45000;
  const source = { A1: cell("供方代码"), B1: cell("数量") };
  const prices = { B2: cell("供应商"), C2: cell("单价"), D2: cell("编号") };
  const expected = Array.from({ length: count }, (_, n) => {
    const rate = 1005 + 100 * (n % 37), row = count + 2 - n;
    prices["B" + row] = cell("供应商" + code(n));
    prices["C" + row] = cell((rate / 1000).toFixed(3));
    prices["D" + row] = cell(code(n));
    return { name: "供应商" + code(n), rate: BigInt(rate), mills: 0n, count: 0 };
  });
  for (let i = 0; i < lines; i++) {
    const n = i * 811 % count, qty = i % 7 + 1;
    source["A" + (i + 2)] = cell(code(n));
    source["B" + (i + 2)] = cell(qty);
    expected[n].mills += BigInt(qty) * expected[n].rate;
    expected[n].count++;
  }

  const orders = book("订单", tab("数据", source)), catalog = book("价目", tab("数据", prices));
  const { read, edit, workspace } = setup(orders, catalog);
  const selector = { id: orders.id, sheet: "数据", range: "A1:B" + (lines + 1) };
  const aggregate = {
    lookup: { id: catalog.id, sheet: "数据", range: "B2:D" + (count + 2), key: "@供方代码", foreign_key: "@编号" },
    group_by: [{ column: "lookup.B" }],
    metrics: [{ name: "实付", column: "B", op: "sum", multiply_by: "lookup.C" }],
  };
  let version;
  for (const rounding of ["final", "group"]) {
    const result = await read({ ...selector, query: { ...aggregate, rounding, top: { metric: "实付", limit: 12 } } });
    version = result.content_version;
    const ranked = expected.map(item => ({ ...item, amount: rounding === "group" ? cents(item.mills) * 10n : item.mills }))
      .sort((a, b) => Number(b.amount - a.amount) || (a.name < b.name ? -1 : 1));
    const total = ranked.reduce((sum, g) => sum + g.amount, 0n);
    const best = ranked.slice(0, 12);
    assert.equal(result.matched_rows, lines);
    assert.equal(result.top.group_count, count);
    assert.equal(result.lookup.id, catalog.id);
    assert.deepEqual([result.lookup.key, result.lookup.foreign_key], ["A", "D"]);
    assert.equal(result.totals["实付"], displayCents(cents(total)));
    assert.equal(result.top.total, result.totals["实付"]);
    assert.deepEqual(result.rows, best.map(g => [g.name, displayCents(cents(g.mills))]));
    assert.deepEqual(result.row_counts, best.map(g => g.count));
    assert.deepEqual(result.top.row_share_percent, best.map(g => percent(g.amount, total)));
    let cumulative = 0n;
    for (const [i, g] of best.entries()) {
      cumulative += g.amount;
      assert.deepEqual(result.top.cumulative[i], { subtotal: displayCents(cents(cumulative)), share_percent: percent(cumulative, total) });
    }
    assert.equal(result.top.subtotal, displayCents(cents(cumulative)));
    assert.equal(result.top.share_percent, percent(cumulative, total));
  }
  const query = { ...aggregate, rounding: "group" };
  const all = await read({ ...selector, query });
  assert.deepEqual(all.rows, expected.map(g => [g.name, displayCents(cents(g.mills))]));
  assert.deepEqual(all.row_counts, expected.map(g => g.count));
  const result = await edit({ id: orders.id, base_version: version, operations: [
    { op: "query_to_sheet", sheet: selector.sheet, range: selector.range, query, name: "按供应商" },
  ] });
  const total = displayCents(expected.reduce((sum, g) => sum + cents(g.mills), 0n));
  assert.equal(result.reports[0].totals["实付"], total);
  const output = workspace.target(orders.id).workbook.sheets.at(-1).cells;
  for (const [i, g] of expected.entries()) {
    assert.equal(output["A" + (i + 2)].value, g.name);
    assert.equal(output["B" + (i + 2)].value, displayCents(cents(g.mills)));
  }
  assert.equal(output["B" + (count + 2)].value, total);
});

test("cross-file document lookup supports a sparse pivot, and its written cells replay after lookup edits", async () => {
  const source = book("订单", tab("明细", {
    A1: cell("编码"), B1: cell("月份"), C1: cell("数量"),
    A2: cell("P1"), B2: cell("2026-01"), C2: cell(2),
    A3: cell("P1"), B3: cell("2026-01"), C3: cell(3),
    A4: cell("P2"), B4: cell("2026-02"), C4: cell(1),
  }));
  const document = { id: "说明", title: "说明", type: "文档", html:
    "<table><tr><th>货号</th><th>类别</th><th>单价</th></tr>" +
    "<tr><td>P2</td><td>乙</td><td>0.105</td></tr><tr><td>P1</td><td>甲</td><td>1.005</td></tr></table>" };
  const { read, edit, workspace } = setup(source, document);
  const lookup = { id: document.id, table: "T1", range: "A1:C3", key: "@编码", foreign_key: "@货号" };
  const query = { lookup, group_by: [{ column: "B" }, { column: "lookup.B" }],
    metrics: [{ name: "金额", op: "sum", column: "C", multiply_by: "lookup.C" }] };
  const selector = { id: source.id, sheet: "明细", range: "A1:C4" };
  const baseline = await read({ ...selector, query });
  assert.deepEqual(baseline.rows, [["2026-01", "甲", 5.03], ["2026-02", "乙", 0.11]]);
  assert.equal(baseline.totals["金额"], 5.13);
  const operation = { op: "query_to_sheet", sheet: selector.sheet, range: selector.range, query, name: "透视", pivot_column: "lookup.B" };
  await edit({ id: source.id, base_version: baseline.content_version, operations: [operation] });
  const snapshot = workspace.target(source.id).workbook.sheets.at(-1);
  assert.deepEqual(["A1","B1","C1","D1"].map(a => snapshot.cells[a].value), ["月份", "乙", "甲", "合计"]);
  assert.deepEqual(["B2", "C2", "D2", "B3", "C3", "D3", "B4", "C4", "D4"].map(a => snapshot.cells[a]?.value),
    [undefined, 5.03, 5.03, 0.11, undefined, 0.11, 0.11, 5.03, 5.13]);

  const proposal = workspace.deliveryChanges[0].workbookEdit;
  const docVersion = (await read({ id: document.id, table: "T1", range: "A1:C3" })).content_version;
  await edit({ id: document.id, base_version: docVersion, operations: [
    { op: "set_cells", table: "T1", cells: [{ cell: "C2", value: 100 }] },
  ] });
  assert.equal((await read({ ...selector, query })).totals["金额"], 105.03);
  assert.deepEqual(replayWorkbookEdit(source.workbook, proposal).sheets.at(-1), snapshot);
});

test("50,000 tied groups keep stable key order, safe decimal strings and bounded metric state", async () => {
  const cells = { A1: cell("编号"), B1: cell("金额") };
  for (let row = 2; row <= 50001; row++) {
    cells["A" + row] = cell(50002 - row);
    cells["B" + row] = cell("9007199254740992.005");
  }
  const file = book("流水", tab("明细", cells));
  const { read } = setup(file);
  const args = { id: file.id, sheet: "明细", range: "A1:B50001" };
  const metric = { name: "合计", column: "B", op: "sum" };
  const query = { group_by: [{ column: "A" }], metrics: [metric], top: { metric: "合计", limit: 3 } };
  const result = await read({ ...args, query });
  assert.deepEqual(result.rows, [1, 2, 3].map(key => [key, "9007199254740992.01"]));
  assert.equal(result.top.group_count, 50000);
  assert.equal(result.totals["合计"], String(9007199254740992005n * 50000n / 1000n));
  const metrics = [metric, ...Array.from({ length: 11 }, (_, i) => ({ ...metric, name: "指标" + i }))];
  await assert.rejects(read({ ...args, query: { ...query, metrics } }), /当前维度和指标最多可统计/);
});

test("lookups see preceding same-workbook operations, with implicit and explicit file IDs", async () => {
  const input = book("book", tab("订单", { A1: cell("编码"), B1: cell("数量"), A2: cell("K"), B2: cell(3) }),
    tab("价目", { C1: cell("编号"), D1: cell("单价"), C2: cell("K"), D2: cell(1) }));
  const { read, edit, workspace } = setup(input);
  const lookup = { sheet: "价目", range: "C1:D2", key: "@编码", foreign_key: "@编号" };
  const query = { lookup, metrics: [{ name: "应付", column: "B", multiply_by: "lookup.D", op: "sum" }] };
  const operation = { op: "query_to_sheet", sheet: "订单", range: "A1:B2", query, name: "汇总一" };
  await edit({ id: input.id, base_version: (await read({ id: input.id })).content_version, operations: [
    { op: "set_cells", sheet: "价目", cells: [{ cell: "D2", value: 2 }] }, operation,
    { op: "set_cells", sheet: "订单", cells: [{ cell: "B2", value: 4 }] },
    { ...operation, query: { ...query, lookup: { ...lookup, id: input.id } }, name: "汇总二" },
  ] });
  const result = workspace.target(input.id).workbook;
  assert.deepEqual(result.sheets.slice(2).map(s => s.cells.A2.value), [6, 8]);
});

test("formula keys shared by main and lookup sheets use one workbook calculation", async () => {
  const source = book("book", tab("Orders", { A1: cell("key"), A2: { formula: "=RAND()" }, B1: cell("qty"), B2: cell(3) }),
    tab("Prices", { A1: cell("key"), A2: { formula: "=Orders!A2" }, B1: cell("price"), B2: { formula: "=1+3" } }));
  const { read } = setup(source);
  const result = await read({ id: source.id, sheet: "Orders", range: "A1:B2", query: {
    lookup: { sheet: "Prices", range: "A1:B2", key: "@key", foreign_key: "@key" },
    metrics: [{ name: "金额", column: "B", multiply_by: "lookup.B", op: "sum" }],
  } });
  assert.equal(result.totals["金额"], 12);
});

test("a duplicate summary name rolls back the batch and the tool explains how to retry", async () => {
  const input = book("book", tab("明细", { A1: cell("件数"), A2: cell(4) }));
  const { read, edit, workspace } = setup(input);
  const id = input.id, base_version = (await read({ id })).content_version;
  const op = { op: "query_to_sheet", sheet: "明细", range: "A1:A2", name: "汇总",
    query: { metrics: [{ name: "件数", column: "A", op: "sum" }] } };
  await assert.rejects(edit({ id, base_version, operations: [{ op: "add_sheet", name: "汇总" }, op] }),
    /已全部回滚.*自动创建.*移除该 add_sheet/);
  await assert.rejects(read({ id, view: "tables" }), /工作表清单用 read_online_file\(\{id\}\)/);
  await assert.rejects(read({ id, sheet: "汇总", range: "A1" }), /工作表不存在.*read_online_file\(\{id\}\)/);
  assert.equal((await read({ id })).content_version, base_version);
  await assert.rejects(edit({ id, base_version, operations: [{ ...op, name: "明细" }] }), /选择未使用的新表名/);
  assert.deepEqual(workspace.target(id).workbook, input.workbook);
  await edit({ id, base_version, operations: [op] });
  const saved = workspace.target(id).workbook;
  assert.deepEqual(saved.sheets[0], input.workbook.sheets[0]);
  assert.equal(saved.sheets[1].cells.A2.value, 4);
});

test("document detail rows use an external sheet or another document table; bad keys and headers fail atomically", async () => {
  const catalog = book("目录", tab("价目", { B1: cell("编码"), C1: cell("价格"), D1: cell("价格"),
    B2: cell("A"), C2: cell(4), D2: cell(4), B3: cell("B"), C3: cell(5), D3: cell(5) }));
  const document = { id: "采购", title: "采购", type: "文档", html:
    "<table><tr><th>SKU</th><th>件数</th></tr><tr><td>A</td><td>5</td></tr><tr><td>A</td><td>2</td></tr></table>" +
    "<table><tr><th>品号</th><th>单价</th></tr><tr><td>A</td><td>3</td></tr></table>" };
  const { read, edit, workspace } = setup(catalog, document);
  const selector = { id: document.id, table: "T1", range: "A1:B3" };
  const lookup = { id: catalog.id, sheet: "价目", range: "B1:D3", key: "@SKU", foreign_key: "@编码" };
  const metrics = [{ name: "金额", column: "B", op: "sum", multiply_by: "lookup.C" }];
  const query = { lookup, metrics };
  assert.equal((await read({ ...selector, query })).totals["金额"], 28);
  const otherTable = { table: "T2", range: "A1:B2", key: "@SKU", foreign_key: "@品号" };
  assert.equal((await read({ ...selector, query: { lookup: otherTable, metrics: [{ ...metrics[0], multiply_by: "lookup.B" }] } })).totals["金额"], 21);
  for (const [overrides, error] of [
    [{ key: "@不存在" }, /匹配 0 列/], [{ foreign_key: "@价格" }, /匹配 2 列/],
    [{ foreign_key: "A" }, /超出关联范围/], [{ foreign_key: "C" }, /主表 A2 找不到匹配/],
    [{ sheet: "错表" }, /工作表不存在/],
  ]) await assert.rejects(read({ ...selector, query: { ...query, lookup: { ...lookup, ...overrides } } }), error);
  const meta = await read({ id: catalog.id });
  // Two duplicate keys in the external document. Roll back the earlier write too.
  await assert.rejects(edit({ id: catalog.id, base_version: meta.content_version, operations: [
    { op: "set_cells", sheet: "价目", cells: [{ cell: "C2", value: 100 }] },
    { op: "query_to_sheet", name: "汇总", sheet: "价目", range: "B1:D3",
      query: { lookup: { id: document.id, table: "T1", range: "A1:B3", key: "@编码", foreign_key: "@SKU" }, metrics: [
        { name: "汇总", column: "C", op: "sum", multiply_by: "lookup.B" },
      ] } },
  ] }), /关联表 A3 的键重复/);
  assert.deepEqual(workspace.target(catalog.id).workbook, catalog.workbook);
  assert.equal((await read({ id: catalog.id })).content_version, meta.content_version);
});

test("sparse pivot dimensions are bounded before the output matrix is built", async () => {
  const cells = { A1: cell("客户"), B1: cell("产品") };
  for (let i = 1; i <= 6000; i++) {
    cells["A" + (i + 1)] = cell(i);
    cells["B" + (i + 1)] = cell(code(i));
  }
  const file = book("分析", tab("源表", cells));
  const { read, edit, workspace } = setup(file);
  const base_version = (await read({ id: file.id })).content_version;
  await assert.rejects(edit({ id: file.id, base_version, operations: [
    { op: "query_to_sheet", sheet: "源表", name: "超大矩阵", range: "A1:B6001", pivot_column: "B",
      query: { group_by: [{ column: "A" }, { column: "B" }], metrics: [{ name: "笔数", column: "B", op: "count" }] } },
  ] }), /透视表展开为 6002 行 × 6002 列/);
  assert.equal(workspace.target(file.id).workbook.sheets.length, 1);
});
