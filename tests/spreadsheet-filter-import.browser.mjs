import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import ExcelJS from "exceljs";
import JSZip from "jszip";

const root = new URL("../", import.meta.url);
const { chromium } = createRequire(new URL("server/package.json", root))("playwright-core");

async function filteredFile(table) {
  const source = new ExcelJS.Workbook();
  const sheet = source.addWorksheet("筛选回归");
  const headers = ["编号", "状态"];
  const rows = [["R4", "已完成"], ["R5", "待处理"], ["R6", "已完成"], ["R7", "暂缓"], ["R8", "已完成"]];
  sheet.getCell("B1").value = "范围上方";
  if (table) {
    sheet.addTable({name: "Records", ref: "B3", headerRow: true, totalsRow: false,
      columns: headers.map(name => ({name, filterButton: true})), rows});
  } else {
    [headers, ...rows].forEach(([id, status], i) => {
      sheet.getCell("B" + (i + 3)).value = id;
      sheet.getCell("C" + (i + 3)).value = status;
    });
    sheet.autoFilter = "B3:C8";
  }
  sheet.getCell("C9").value = "范围外手动隐藏";
  sheet.getCell("C10").value = "范围外可见";
  // 5 and 7 are hidden by the criteria. Rows 6 and 9 are manually hidden.
  for (const row of [5, 6, 7, 9]) sheet.getRow(row).hidden = true;
  const zip = await JSZip.loadAsync(await source.xlsx.writeBuffer());
  const part = table ? "xl/tables/table1.xml" : "xl/worksheets/sheet1.xml";
  const original = await zip.file(part).async("string");
  // ExcelJS writes the range, but not native value-list filter criteria.
  const filter = '<autoFilter ref="B3:C8"><filterColumn colId="1"><filters>' +
    '<filter val="已完成"/></filters></filterColumn></autoFilter>';
  const xml = original.replace(/<autoFilter\b[^>]*(?:\/>|>[\s\S]*?<\/autoFilter>)/, filter);
  assert.notEqual(xml, original);
  zip.file(part, xml);
  return {name: table ? "表格筛选.xlsx" : "区域筛选.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: await zip.generateAsync({type: "nodebuffer"})};
}

async function importFile(page, file) {
  await page.getByRole("button", {name: "新建根目录文件"}).click();
  await page.locator("#kind").selectOption("表格");
  await page.locator("#sheetImport").setInputFiles(file);
  await page.waitForFunction(() => !document.getElementById("submit").disabled);
  assert.equal(await page.locator("#sheetImport").evaluate(el => el.validationMessage), "");
  await page.getByRole("button", {name: "创建", exact: true}).click();
  await page.locator('[data-cell="B3"]').waitFor();
}

async function visibleRows(page) {
  await page.evaluate(() => new Promise(requestAnimationFrame));
  return page.locator('.ss-cell[data-cell^="C"]').evaluateAll(cells =>
    cells.map(cell => Number(cell.dataset.cell.slice(1))).filter(row => row <= 10).sort((a, b) => a - b));
}

async function reopen(page) {
  await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
  await page.reload();
  await page.locator('[data-cell="C1"]').waitFor();
}

async function savedWorkspace(t, browser, file) {
  const data = await mkdtemp(path.join(tmpdir(), "xuye-saved-filters-"));
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const server = spawn(process.execPath, ["server/index.mjs"], {cwd: root, stdio: ["ignore", "pipe", "inherit"],
    env: {PATH: process.env.PATH, HOST: "127.0.0.1", PORT: String(port), XUYE_ORIGIN: origin,
      XUYE_DATA: data, XUYE_USERNAME: "qa", XUYE_PASSWORD: "fixture-local"}});
  t.after(async () => {
    if (server.exitCode == null && server.signalCode == null) {
      const ended = once(server, "exit");
      server.kill();
      await ended;
    }
    await rm(data, {recursive: true, force: true});
  });
  await Promise.race([once(server.stdout, "data"),
    once(server, "exit").then(([code]) => { throw Error("Workspace exited with code " + code); })]);
  const page = await browser.newPage({baseURL: origin, viewport: {width: 1500, height: 950}});
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  for (const [endpoint, body] of [["login", {username: "qa", password: "fixture-local"}],
    ["workspace", {revision: 0, data: {docs: file ? [file] : [], folders: [], chats: []}}]]) {
    const response = await page.request.post("/api/" + endpoint, {data: body});
    assert.ok(response.ok(), await response.text());
  }
  await page.goto(file ? "/qa/" + file.id : "/");
  return page;
}

test("XLSX 筛选导入及恢复（Chromium）", async t => {
  const executablePath = process.env.XUYE_CHROME || [chromium.executablePath(),
    "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync);
  const browser = await chromium.launch(executablePath ? {executablePath} : {channel: "chrome"});
  t.after(() => browser.close());
  for (const table of [false, true]) {
    await t.test(table ? "Excel 表格筛选" : "工作表区域筛选", async sub => {
      let page;
      if (table) page = await savedWorkspace(sub, browser);
      else {
        page = await browser.newPage({viewport: {width: 1500, height: 950}});
        sub.after(() => page.close());
        await page.goto(new URL("叙页产品需求工作台.html", root).href);
      }
      page.setDefaultTimeout(5000);
      await importFile(page, await filteredFile(table));
      if (table) await reopen(page);

      const header = page.getByRole("button", {name: "筛选 C 列", exact: true});
      const toggle = page.getByRole("button", {name: "筛选", exact: true});
      const before = [1, 2, 3, 4, 8, 10], after = [1, 2, 3, 4, 5, 7, 8, 10];
      assert.deepEqual(await visibleRows(page), before);
      assert.equal(await toggle.getAttribute("aria-pressed"), "true");
      assert.equal(await header.getAttribute("aria-pressed"), "true");
      await header.click();
      const option = name => page.getByRole("checkbox", {name, exact: true});
      const all = option("全选");
      assert.equal(await option("已完成").isChecked(), true);
      assert.equal(await option("待处理").isChecked(), false);
      assert.equal(await option("暂缓").isChecked(), false);
      assert.equal(await option("范围外可见").count(), 0);
      assert.equal(await all.evaluate(el => el.indeterminate), true);
      await all.click();
      assert.equal(await all.isChecked(), true);
      await all.click();
      for (const name of ["已完成", "待处理", "暂缓"]) assert.equal(await option(name).isChecked(), false);
      await option("待处理").check();
      assert.equal(await all.evaluate(el => el.indeterminate), true);
      await page.getByRole("button", {name: "取消", exact: true}).click();
      assert.deepEqual(await visibleRows(page), before);
      await header.click();
      await all.click();
      await page.getByRole("button", {name: "确定", exact: true}).click();
      assert.deepEqual(await visibleRows(page), after);
      await header.click();
      await all.click();
      await option("已完成").check();
      await page.getByRole("button", {name: "确定", exact: true}).click();
      assert.deepEqual(await visibleRows(page), before);
      await header.click();
      await page.getByRole("button", {name: "清除此列筛选", exact: true}).click();
      await page.getByRole("button", {name: "确定", exact: true}).click();
      assert.deepEqual(await visibleRows(page), after);

      await header.click();
      await option("暂缓").uncheck();
      await page.getByRole("button", {name: "确定", exact: true}).click();
      assert.deepEqual(await visibleRows(page), after.filter(row => row !== 7));
      await toggle.click();
      assert.deepEqual(await visibleRows(page), after);
      assert.equal(await toggle.getAttribute("aria-pressed"), "false");
      if (table) {
        await reopen(page);
        assert.deepEqual(await visibleRows(page), after);
      }
    });
  }
  await t.test("旧版已存工作簿显示隐藏行并撤销", async sub => {
    const cells = Object.fromEntries(Array.from({length: 10}, (_, i) => ["C" + (i + 1), {value: "记录 " + (i + 1)}]));
    const sheet = {id: "legacy", name: "旧版", cells, hiddenRows: [3, 6, 9], hiddenColumns: [2]};
    const other = {id: "other", name: "其他工作表", cells: {C2: {value: "隐藏记录"}}, hiddenRows: [2]};
    const file = {id: randomUUID(), title: "旧版导入结果", type: "表格", workbook: {sheets: [sheet, other]}};
    const page = await savedWorkspace(sub, browser, file);
    await page.locator('[data-cell="C1"]').waitFor();
    const original = [1, 2, 4, 5, 7, 8, 10], all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    assert.deepEqual(await visibleRows(page), original);
    await page.getByRole("rowheader", {name: "1", exact: true}).click();
    await page.getByRole("button", {name: "显示所有隐藏行"}).click();
    assert.deepEqual(await visibleRows(page), all);
    await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
    const saved = await page.request.get("/api/workspace/file", {params: {id: file.id}});
    assert.ok(saved.ok(), await saved.text());
    const sheets = (await saved.json()).file.workbook.sheets;
    assert.deepEqual(sheets[0].hiddenRows ?? [], []);
    assert.deepEqual(sheets[0].hiddenColumns, [2]);
    assert.deepEqual(sheets[0].cells, cells);
    assert.deepEqual(sheets[1], other);
    await page.keyboard.press("ControlOrMeta+z");
    assert.deepEqual(await visibleRows(page), original);
    await reopen(page);
    assert.deepEqual(await visibleRows(page), original);
  });
});
