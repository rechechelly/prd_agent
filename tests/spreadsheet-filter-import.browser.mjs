import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

test("工作表交互与 XLSX 往返（Chromium）", async t => {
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
  await t.test("选整列、整行时浮动工具和粘贴菜单避开选区，网格保持原位", async sub => {
    const file = {id: randomUUID(), title: "悬浮工具", type: "表格", workbook: {
      sheets: [{id: "main", name: "明细", cells: {A1: {value: "日期"}, B1: {value: "金额"}}}],
    }};
    const page = await savedWorkspace(sub, browser, file);
    const grid = page.getByRole("grid", {name: "工作表网格"});
    const tools = page.getByRole("toolbar", {name: "选区工具"});
    async function verifyOverlay(overlay, original) {
      await overlay.waitFor();
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const current = await grid.boundingBox();
      assert.equal(current.y, original.y, "浮层不能移动网格顶边");
      assert.equal(current.x, original.x);
      assert.equal(current.width, original.width);
      assert.ok(await overlay.evaluate(el => {
        const box = el.getBoundingClientRect();
        const bounds = document.querySelector(".ss-grid").getBoundingClientRect();
        return [...document.querySelectorAll('.ss-cell[aria-selected="true"]')].every(cell => {
          const r = cell.getBoundingClientRect();
          return box.right <= Math.max(r.left, bounds.left) || box.left >= Math.min(r.right, bounds.right) ||
            box.bottom <= Math.max(r.top, bounds.top) || box.top >= Math.min(r.bottom, bounds.bottom);
        });
      }), "浮层应避开可见的选中单元格");
    }
    await page.setViewportSize({width: 1400, height: 920});
    const first = page.locator('[data-cell="A10"]'), last = page.locator('[data-cell="C15"]');
    await first.waitFor();
    await last.waitFor();
    const from = await first.boundingBox(), to = await last.boundingBox();
    const initial = await grid.boundingBox();
    await page.mouse.click(from.x + 6, from.y + 6);
    await page.mouse.down();
    await page.mouse.move(to.x + 6, to.y + 6, {steps: 5});
    await page.mouse.up();
    assert.equal(await page.locator(".ss-address").inputValue(), "A10:C15");
    await verifyOverlay(tools, initial);
    await grid.evaluate(el => { el.scrollTop = 1800; });
    await tools.waitFor({state: "hidden"});
    await grid.evaluate(el => { el.scrollTop = 0; });
    await verifyOverlay(tools, initial);
    for (const width of [1400, 960]) {
      await page.setViewportSize({width, height: 850});
      const column = page.getByRole("columnheader", {name: "C", exact: true});
      await column.waitFor();
      const before = await grid.boundingBox();
      await column.evaluate(header => {
        const bar = document.querySelector(".ss-selection-tools");
        const columnSelector = '[role="columnheader"][data-column="' + header.dataset.column + '"]';
        document.addEventListener("pointerup", () => {
          const overlay = bar.getBoundingClientRect(), col = document.querySelector(columnSelector).getBoundingClientRect();
          const grid = document.querySelector(".ss-grid").getBoundingClientRect();
          window.toolbarCoveredColumnOnRelease = !bar.hidden && getComputedStyle(bar).visibility === "visible" &&
            overlay.left < col.right && overlay.right > col.left && overlay.top < grid.bottom && overlay.bottom > col.bottom;
        }, {once: true});
      });
      await column.click();
      assert.equal(await page.evaluate(() => window.toolbarCoveredColumnOnRelease), false,
        "松开鼠标时不能用旧坐标展示工具栏");
      await verifyOverlay(tools, before);
    }
    for (const width of [1500, 950]) {
      await page.setViewportSize({width, height: 800});
      await page.getByRole("columnheader", {name: "C", exact: true}).waitFor();
      const before = await grid.boundingBox();
      for (const [role, name] of [["columnheader", "C"], ["rowheader", "7"]]) {
        await page.getByRole(role, {name, exact: true}).click();
        await verifyOverlay(tools, before);
        await tools.getByRole("combobox", {name: "粘贴"}).click();
        await verifyOverlay(page.getByRole("listbox", {name: "粘贴"}), before);
        await page.keyboard.press("Escape");
      }
    }
    await page.getByRole("button", {name: "放大表格", exact: true}).click();
    await page.getByRole("columnheader", {name: "A", exact: true}).click();
    const before = await grid.boundingBox();
    const header = await page.getByRole("columnheader", {name: "A", exact: true})
      .evaluate(el => el.getBoundingClientRect().toJSON());
    await page.keyboard.down("Shift");
    await page.mouse.click(before.x + before.width - 12, header.y + header.height / 2);
    await page.keyboard.up("Shift");
    await verifyOverlay(tools, before);
    await tools.getByRole("combobox", {name: "粘贴"}).click();
    await verifyOverlay(page.getByRole("listbox", {name: "粘贴"}), before);
  });
  await t.test("顶栏同一按钮可连续合并和拆分，随选区与工作表更新", async sub => {
    const file = {id: randomUUID(), title: "合并单元格", type: "表格", workbook: {sheets: [
      {id: "main", name: "明细", cells: {A1: {value: "标题"}}},
      {id: "other", name: "其他", cells: {}},
    ]}};
    const page = await savedWorkspace(sub, browser, file);
    const toolbar = page.locator(".ss-toolbar");
    const toggle = toolbar.getByRole("button", {name: /^(合并单元格|取消合并)$/});
    const cell = key => page.locator(`[data-cell="${key}"]`);
    const address = page.locator(".ss-address");
    async function selectRange(range) {
      await address.fill(range);
      await address.press("Enter");
    }
    async function checkToggle(label, enabled) {
      assert.equal(await toggle.getAttribute("aria-label"), label);
      assert.equal(await toggle.getAttribute("title"), label);
      assert.equal(await toggle.getAttribute("aria-pressed"), String(label === "取消合并"));
      assert.equal(await toggle.isEnabled(), enabled);
    }

    await cell("B2").waitFor();
    await checkToggle("合并单元格", false);
    await selectRange("A1:B1, A3:B3");
    await checkToggle("合并单元格", false);
    await page.getByRole("rowheader", {name: "1", exact: true}).click();
    await checkToggle("合并单元格", false);
    await selectRange("A1:B2");
    await checkToggle("合并单元格", true);
    await toggle.click();
    await cell("B2").waitFor({state: "detached"});
    await checkToggle("取消合并", true);
    await toggle.click();
    await cell("B2").waitFor();
    await checkToggle("合并单元格", true);

    await toggle.click();
    await cell("B2").waitFor({state: "detached"});
    await selectRange("B2:C3");
    await checkToggle("合并单元格", false);
    await cell("C3").click();
    await checkToggle("合并单元格", false);
    await cell("A1").click();
    await checkToggle("取消合并", true);
    await page.getByRole("tab", {name: "其他", exact: true}).click();
    await cell("B2").waitFor();
    await checkToggle("合并单元格", false);
    await page.getByRole("tab", {name: "明细", exact: true}).click();
    await cell("B2").waitFor({state: "detached"});
    await checkToggle("取消合并", true);
    await toggle.click();
    await cell("B2").waitFor();
    assert.equal(await cell("A1").textContent(), "标题");
  });
  await t.test("顶栏合并含数据的选区可取消，确认后撤销恢复值和公式", async sub => {
    const cells = {A1: {value: "标题"}, B1: {value: "备注"}, B2: {formula: "=1+2"}};
    const file = {id: randomUUID(), title: "合并确认", type: "表格",
      workbook: {sheets: [{id: "main", name: "明细", cells}]}};
    const page = await savedWorkspace(sub, browser, file);
    const address = page.locator(".ss-address");
    const toolbar = page.locator(".ss-toolbar");
    const merge = toolbar.getByRole("button", {name: "合并单元格", exact: true});
    const cell = key => page.locator(`[data-cell="${key}"]`);
    await address.fill("A1:B2");
    await address.press("Enter");
    async function confirmMerge(accept) {
      let message;
      page.once("dialog", async dialog => {
        message = dialog.message();
        if (accept) await dialog.accept();
        else await dialog.dismiss();
      });
      await merge.click();
      assert.match(message, /左上角/);
    }

    await confirmMerge(false);
    assert.equal(await merge.getAttribute("aria-pressed"), "false");
    assert.equal(await cell("B1").textContent(), "备注");
    assert.equal(await cell("B2").textContent(), "3");
    await confirmMerge(true);
    await cell("B2").waitFor({state: "detached"});
    assert.equal(await cell("A1").textContent(), "标题");
    await page.locator(".ss-grid").focus();
    await page.keyboard.press("ControlOrMeta+z");
    await cell("B2").waitFor();
    assert.equal(await merge.getAttribute("aria-pressed"), "false");
    assert.equal(await cell("B1").textContent(), "备注");
    assert.equal(await cell("B2").textContent(), "3");
    await cell("B2").click();
    assert.equal(await page.getByRole("textbox", {name: "公式编辑栏"}).inputValue(), "=1+2");
  });
  await t.test("顶部工具按选区添加边框，右对齐缩进和换行符合显示结果", async sub => {
    const cells = { A1: { value: "WORKING WORKING WORKING WORKING WORKING", style: { border: 1 } },
      C2: { value: 1234 }, D2: { value: 7, style: { fontSize: 36, indent: 40 } } };
    const file = { id: randomUUID(), title: "单元格格式回归", type: "表格",
      workbook: { sheets: [{ id: "formats", name: "明细", cells }] } };
    const page = await savedWorkspace(sub, browser, file);
    const toolbar = page.getByRole("toolbar", {name: "工作表工具"});
    const address = page.getByRole("textbox", {name: "名称框"});
    const cell = key => page.locator('[data-cell="' + key + '"]');
    await address.fill("A1:B2");
    await address.press("Enter");
    await toolbar.getByRole("combobox", {name: "边框"}).click();
    await toolbar.getByRole("option", {name: "下框线"}).click();
    await page.waitForFunction(() => document.querySelector('[data-cell="B2"]')?.style.borderBottom);
    assert.ok(await cell("A1").evaluate(el => el.style.borderTop));
    assert.equal(await cell("A1").evaluate(el => el.style.borderBottom), "");
    assert.ok(await cell("A2").evaluate(el => el.style.borderBottom));
    assert.equal(await cell("C2").evaluate(el => el.style.borderBottom), "");

    await cell("C2").click();
    const padding = await cell("C2").evaluate(el => parseFloat(getComputedStyle(el).paddingRight));
    await toolbar.getByRole("button", {name: "增加缩进"}).click();
    await page.waitForFunction(p => parseFloat(getComputedStyle(document.querySelector('[data-cell="C2"]')).paddingRight) > p, padding);
    await cell("D2").click();
    assert.equal(await cell("D2").evaluate(el => el.offsetWidth), await cell("D1").evaluate(el => el.offsetWidth));
    await toolbar.getByRole("button", {name:"增加缩进"}).click();
    await address.fill("C2:D2");
    await address.press("Enter");
    await toolbar.getByRole("button", {name: "增大字号"}).click();
    await page.waitForFunction(() => document.querySelector('[data-cell="C2"]')?.style.fontSize === "12pt" &&
      document.querySelector('[data-cell="D2"]')?.style.fontSize === "37pt");
    await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
    const saved = await page.request.get("/api/workspace/file", {params: {id: file.id}});
    assert.equal((await saved.json()).file.workbook.sheets[0].cells.D2.style.indent, 41);
    await cell("A1").click();
    await toolbar.getByRole("button", {name: "自动换行"}).click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-cell="A1"]');
      if (!el || el.style.whiteSpace !== "pre-wrap") return false;
      const text = document.createRange();
      text.selectNodeContents(el);
      const lines = text.getClientRects(), box = el.getBoundingClientRect();
      return lines.length > 1 && lines[0].top >= box.top && lines[lines.length - 1].bottom <= box.bottom;
    });
  });
  await t.test("行列边界拖动及双击自适应，撤销和刷新可恢复尺寸", async sub => {
    const cells = {
      B1: { value: "名称" },
      B250: { value: "一个位于屏幕下方、需要完整显示的中文供应商名称" },
      C2: { formula: '="第一行"&CHAR(10)&"第二行"&CHAR(10)&"第三行"', style: { wrap: true } },
    };
    const file = { id: randomUUID(), title: "行列尺寸", type: "表格",
      workbook: { sheets: [{ id: "detail", name: "明细", rowHeights: { 2: 15 }, cells }] } };
    const page = await savedWorkspace(sub, browser, file);
    await page.waitForFunction(() => document.querySelector('[data-cell="B1"]')?.textContent === "名称");
    const col = '.ss-col[data-column="1"]', row = '.ss-row[data-row="1"]';
    // Virtualized headers are replaced on redraw. Measure the mounted node in one frame.
    async function bounds(selector) {
      const result = await page.waitForFunction(selector => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return box?.width && box.height ? box.toJSON() : false;
      }, selector);
      return result.jsonValue();
    }
    const nextFrame = () => page.evaluate(() => new Promise(requestAnimationFrame));
    const initialWidth = (await bounds(col)).width;
    const initialHeight = (await bounds(row)).height;
    async function useEdge(header, axis, delta) {
      const box = await bounds(header), horizontal = axis === "column";
      const x = box.x + (horizontal ? box.width - 1 : box.width / 2);
      const y = box.y + (horizontal ? box.height / 2 : box.height - 1);
      if (delta === undefined) await page.mouse.dblclick(x, y);
      else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + (horizontal ? delta : 0), y + (horizontal ? 0 : delta), {steps: 3});
        await page.mouse.up();
      }
      await nextFrame();
    }
    await useEdge(col, "column", 36);
    assert.equal((await bounds(col)).width, initialWidth + 36);
    await useEdge(row, "row", 12);
    assert.equal((await bounds(row)).height, initialHeight + 12);
    await page.keyboard.press("ControlOrMeta+z");
    await nextFrame();
    assert.equal((await bounds(row)).height, initialHeight);
    assert.equal((await bounds(col)).width, initialWidth + 36);
    await useEdge(col, "column");
    await useEdge(row, "row");
    const width = (await bounds(col)).width, height = (await bounds(row)).height;
    assert.ok(width > initialWidth + 36, "应计入未滚动到的长文本");
    assert.ok(height > initialHeight + 12, "按带换行的公式结果计算行高");
    await reopen(page);
    await page.waitForFunction(({width, height}) =>
      document.querySelector('.ss-col[data-column="1"]')?.getBoundingClientRect().width === width &&
      document.querySelector('.ss-row[data-row="1"]')?.getBoundingClientRect().height === height, {width, height});
  });
  await t.test("公式跨工作表取参，确认只写原格，取消保留原公式", async sub => {
    const file = {id: randomUUID(), title: "跨表取参", type: "表格", workbook: {sheets: [
      {id: "sum", name: "汇总", cells: {C4: {value: 7}, A1: {value: 1}}},
      {id: "data", name: "华东 O'Brien", cells: {B2: {value: 10}, B3: {value: 20}}},
      {id: "extra", name: "调整", cells: {A2: {value: 4}}},
    ]}};
    const page = await savedWorkspace(sub, browser, file);
    const tab = name => page.getByRole("tab", {name, exact: true});
    const cell = key => page.locator('[data-cell="' + key + '"]');
    const formula = page.getByRole("textbox", {name: "公式编辑栏"});
    await cell("C4").dblclick();
    await page.locator(".ss-editor:visible").fill("=SU");
    await page.getByRole("option", {name: "SUM", exact: true}).click();
    await tab("华东 O'Brien").click();
    assert.equal(await formula.inputValue(), "=SUM()");
    await page.waitForFunction(() => document.querySelector('[data-cell="B2"]')?.textContent === "10");
    await cell("B3").waitFor();
    const point = key => cell(key).evaluate(el => el.getBoundingClientRect().toJSON());
    const start = await point("B2"), end = await point("B3");
    await page.mouse.move(start.x + 10, start.y + 10);
    await page.mouse.down();
    await page.mouse.move(end.x + 10, end.y + 10, {steps: 4});
    await page.mouse.up();
    assert.equal(await formula.inputValue(), "=SUM('华东 O''Brien'!B2:B3)");
    await formula.pressSequentially(",");
    await tab("调整").click();
    await cell("A2").click();
    await formula.pressSequentially(",");
    await tab("汇总").click();
    await cell("A1").click();
    await formula.press("Shift+Digit0");
    const expected = "=SUM('华东 O''Brien'!B2:B3,'调整'!A2,A1)";
    assert.equal(await formula.inputValue(), expected);
    await page.getByRole("button", {name: "确认编辑", exact: true}).click();
    await reopen(page);
    assert.equal(await cell("C4").innerText(), "35");
    await cell("C4").click();
    assert.equal(await formula.inputValue(), expected);
    for (const key of ["Escape", "Enter"]) {
      await formula.fill("=");
      await tab("调整").click();
      await cell("A2").click();
      await formula.press(key);
      assert.equal(await tab("汇总").getAttribute("aria-selected"), "true");
      assert.equal(await formula.inputValue(), key === "Enter" ? "='调整'!A2" : expected);
    }
    await reopen(page);
    assert.equal(await cell("C4").innerText(), "4");
    await tab("调整").click();
    await cell("A2").click();
    assert.equal(await formula.inputValue(), "4");
  });
  await t.test("从汇总页下载整本，保留筛选和可恢复的数据", async sub => {
    const label = '华北 & <"甲"> $&';
    const detail = { id: "detail", name: "明细", filterHeaderRow: 2, filterRange: "B2:C6",
      filters: { B: { values: [label] } }, hiddenRows: [6, 8],
      rowHeights: { 3: 30 }, columnWidths: { B: 26 },
      cells: { B2: { value: "地区" }, C2: { value: "金额" }, B3: { value: label }, C3: { value: 2 },
        B4: { value: "华南" }, C4: { value: 10 }, B5: { value: label }, C5: { value: 20 },
        B6: { value: label }, C6: { value: 5 } } };
    const total = { id: "total", name: "汇总", cells: { A1: { formula: "=SUM('明细'!C3:C6)" } } };
    const file = { id: randomUUID(), title: "收入分析", type: "表格",
      workbook: { sheets: [detail, total, { id: "empty", name: "空表", cells: {} }] } };
    const page = await savedWorkspace(sub, browser, file);
    await page.getByRole("tab", {name: "汇总", exact: true}).click();
    async function download(format, filename) {
      await page.getByRole("button", {name: "下载工作簿"}).click();
      const pending = page.waitForEvent("download");
      await page.getByRole("button", {name: format}).click();
      const result = await pending;
      assert.equal(result.suggestedFilename(), filename);
      return readFile(await result.path());
    }
    const csv = await JSZip.loadAsync(await download("CSV 压缩包 (.zip)", "收入分析.zip"));
    assert.deepEqual(Object.keys(csv.files), ["明细.csv", "汇总.csv", "空表.csv"]);
    assert.match(await csv.file("明细.csv").async("string"), /华南,10/);
    assert.equal(await csv.file("汇总.csv").async("string"), "\uFEFF37");

    const buffer = await download("Excel 工作簿 (.xlsx)", "收入分析.xlsx");
    const xlsx = new ExcelJS.Workbook();
    await xlsx.xlsx.load(buffer);
    assert.deepEqual(xlsx.worksheets.map(s => s.name), ["明细", "汇总", "空表"]);
    assert.equal(xlsx.worksheets[1].getCell("A1").result, 37);
    const sheet = xlsx.worksheets[0];
    assert.equal(sheet.autoFilter, "B2:C6");
    assert.equal(sheet.getCell("B4").text, "华南");
    assert.equal(sheet.getRow(4).hidden, true);
    assert.equal(sheet.getRow(8).hidden, true);
    assert.equal(sheet.getRow(3).height, 30);
    assert.equal(sheet.getColumn("B").width, 26);
    await importFile(page, {name: "往返验证.xlsx", mimeType: "application/octet-stream", buffer});
    assert.equal(await page.locator('[data-cell="B4"]').count(), 0);
    await page.getByRole("button", {name: "筛选 B 列", exact: true}).click();
    assert.equal(await page.getByRole("checkbox", {name: label, exact: true}).isChecked(), true);
    await page.getByRole("button", {name: "取消", exact: true}).click();
    await page.getByRole("button", {name: "筛选", exact: true}).click();
    await page.locator('[data-cell="B4"]').waitFor();
    assert.equal(await page.locator('[data-cell="B6"]').count(), 0);
    assert.equal(await page.locator('[data-cell="B8"]').count(), 0);
  });
  await t.test("表头选区可扩展去重，筛选后删除可见行并一次撤销", async sub => {
    const rows = [["客户", "产品", "备注"], ["甲", "A", "首条"], ["乙", "B", "筛选隐藏"],
      ["甲", "A", "重复"], ["甲", "C", "末条"]];
    const cells = Object.fromEntries(rows.flatMap((row, i) =>
      row.map((value, j) => ["ABC"[j] + (i + 1), {value}])));
    const sheet = {id: "detail", name: "明细", cells, filters: {A: {values: ["甲"]}}, filterHeaderRow: 1};
    const file = {id: randomUUID(), title: "筛选操作", type: "表格", workbook: {sheets: [sheet]}};
    const page = await savedWorkspace(sub, browser, file);
    const addr = page.locator(".ss-address");
    await addr.fill("A1:B1");
    await addr.press("Enter");
    const remove = page.getByRole("button", {name: "删除重复项", exact: true});
    await remove.click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("当前选定区域").check();
    await dlg.getByRole("button", {name: "删除重复项", exact: true}).click();
    assert.equal(await dlg.locator("output").textContent(), "所选区域没有重复项");
    await dlg.getByLabel("扩展选定区域").check();
    await dlg.getByRole("button", {name: "删除重复项", exact: true}).click();
    const cell = row => page.locator('[data-cell="C' + row + '"]');
    await page.waitForFunction(() => document.querySelector('[data-cell="C4"]')?.textContent === "末条");
    await page.locator(".ss-grid").focus();
    await page.keyboard.press("ControlOrMeta+z");
    await page.waitForFunction(() => document.querySelector('[data-cell="C4"]')?.textContent === "重复");
    const start = await page.getByRole("rowheader", {name: "2", exact: true}).boundingBox();
    const end = await page.getByRole("rowheader", {name: "4", exact: true}).boundingBox();
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, {steps: 4});
    await page.mouse.up();
    let prompt;
    page.once("dialog", async d => { prompt = d.message(); await d.accept(); });
    await page.getByRole("button", {name: "删除选中行"}).click();
    assert.equal(prompt, "删除选中的 2 行？");
    await page.waitForFunction(() => document.querySelector('[data-cell="C3"]')?.textContent === "末条");
    await page.keyboard.press("ControlOrMeta+z");
    await reopen(page);
    assert.equal(await cell(3).count(), 0);
    await page.getByRole("button", {name: "筛选", exact: true}).click();
    await cell(3).waitFor();
    for (let i = 1; i < rows.length; i++) assert.equal(await cell(i + 1).textContent(), rows[i][2]);
  });
  await t.test("分享访客筛选时 SUBTOTAL 随可见行重算，原工作簿不受影响", async sub => {
    const detail = {id: "detail", name: "明细", filterHeaderRow: 1, filterRange: "A1:B3", cells: {
      A1: {value: "地区"}, B1: {value: "金额"}, A2: {value: "甲"}, B2: {value: 30},
      A3: {value: "乙"}, B3: {value: 20}, D1: {formula: "=SUBTOTAL(9,B2:B3)"}}};
    const total = {id: "total", name: "汇总", cells: {A1: {formula: "='明细'!D1"}}};
    const file = {id: randomUUID(), title: "访客筛选", type: "表格", workbook: {sheets: [detail, total]}};
    const owner = await savedWorkspace(sub, browser, file);
    const link = await owner.request.post("/api/share", {data: {doc: file.id, enabled: true}});
    assert.ok(link.ok(), await link.text());
    const guest = await browser.newPage({viewport: {width: 1500, height: 950}});
    sub.after(() => guest.close());
    await guest.goto((await link.json()).url);
    const subtotal = guest.locator('[data-cell="D1"]');
    assert.equal(await subtotal.textContent(), "50");
    await guest.getByRole("button", {name: "筛选 A 列"}).click();
    await guest.getByRole("checkbox", {name: "乙", exact: true}).uncheck();
    await guest.getByRole("button", {name: "确定", exact: true}).click();
    await guest.waitForFunction(() => document.querySelector('[data-cell="D1"]')?.textContent === "30");
    await guest.getByRole("tab", {name: "汇总", exact: true}).click();
    await guest.waitForFunction(() => document.querySelector('[data-cell="A1"]')?.textContent === "30");
    assert.equal(await owner.locator('[data-cell="D1"]').textContent(), "50");
    await guest.reload();
    assert.equal(await subtotal.textContent(), "50");
  });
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
  await t.test("显式选区内确认筛选和排序，保留范围外的行列", async sub => {
    const cells = {
      B2: {value: "标题"}, B3: {value: "客户"}, C3: {value: "金额"},
      B4: {value: "甲"}, C4: {value: 30}, B5: {value: "乙"}, C5: {value: 10},
      B6: {value: "丙"}, C6: {value: 20}, A4: {value: "左侧"}, D5: {value: "右侧"},
      B8: {value: "独立记录"}, C8: {value: -99},
    };
    const file = {id: randomUUID(), title: "选区筛选", type: "表格",
      workbook: {sheets: [{id: "detail", name: "明细", cells}]}};
    const page = await savedWorkspace(sub, browser, file);
    const addr = page.locator(".ss-address");
    await addr.fill("B3:C6");
    await addr.press("Enter");
    const button = name => page.getByRole("button", {name, exact: true});
    await button("筛选").click();
    await button("筛选 B 列").click();
    assert.equal(await button("筛选 A 列").count(), 0);
    assert.equal(await button("筛选 D 列").count(), 0);
    assert.equal(await page.getByRole("checkbox", {name: "独立记录", exact: true}).count(), 0);
    await page.getByRole("checkbox", {name: "丙", exact: true}).uncheck();
    await button("确定").click();
    await page.locator('[data-cell="B6"]').waitFor({state: "detached"});
    assert.equal(await page.locator('[data-cell="B8"]').textContent(), "独立记录");
    await button("筛选 C 列").click();
    await button("升序").click();
    await reopen(page);
    assert.equal(await page.locator('[data-cell="B4"]').textContent(), "乙");
    assert.equal(await page.locator('[data-cell="B6"]').count(), 0);
    const response = await page.request.get("/api/workspace/file", {params: {id: file.id}});
    assert.ok(response.ok(), await response.text());
    const [sheet] = (await response.json()).file.workbook.sheets;
    assert.equal(sheet.filterRange, "B3:C6");
    assert.deepEqual(sheet.cells, {...cells, B4: cells.B5, C4: cells.C5, B5: cells.B4, C5: cells.C4});
  });
});
