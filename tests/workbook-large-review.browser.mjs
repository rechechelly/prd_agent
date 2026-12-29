import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

const root = new URL("../", import.meta.url);
const { chromium } = createRequire(new URL("server/package.json", root))("playwright-core");
const rows = 126378, sheet = "账单明细";
const hash = workbook => createHash("sha256").update(JSON.stringify(workbook)).digest("hex");

function ledgerFile() {
  const cells = { A1: {value: "交易说明"}, B1: {value: "原账单金额"} };
  const note = "本行保留原始交易摘要。".repeat(10);
  for (let row = 2; row <= rows; row++) {
    cells["A" + row] = {value: "交易-" + row + " " + note};
    cells["B" + row] = {value: row, style: {numberFormat: "0.00"}};
  }
  return {id: randomUUID(), type: "表格", title: "交易账单",
    workbook: {sheets: [{id: "sheet-1", name: sheet, cells}]}};
}

async function startServer(directory) {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const server = spawn(process.execPath, ["server/index.mjs"], {cwd: root, stdio: ["ignore", "pipe", "inherit"],
    env: {PATH: process.env.PATH, HOST: "127.0.0.1", PORT: String(port), XUYE_ORIGIN: origin,
      XUYE_DATA: directory, XUYE_USERNAME: "qa", XUYE_PASSWORD: "fixture-local"}});
  await Promise.race([once(server.stdout, "data"), once(server, "exit").then(([code]) => {
    throw Error("临时工作区启动失败 " + code);
  })]);
  return {server, origin};
}

async function toolResult(tool, args) {
  const reply = await tool.execute(args);
  assert.equal(reply.isError, false, reply.output[0].text);
  return JSON.parse(reply.output[0].text);
}

function requestBytes(request) {
  const payload = request.postDataBuffer();
  return request.headers()["content-encoding"] === "gzip" ? gunzipSync(payload) : payload;
}

function workspaceSave(page, fileId, run, preview) {
  return page.waitForResponse(response => {
    const request = response.request();
    if (!response.url().endsWith("/api/workspace") || request.method() !== "POST") return false;
    const file = JSON.parse(requestBytes(request)).data.docs.find(item => item.id === fileId);
    return file?.workspaceChangeRuns?.includes(run) && !!file.externalReviews?.length === preview;
  });
}

async function assertIncrementalSave(response) {
  assert.ok(response.ok(), await response.text());
  const bytes = requestBytes(response.request()).length;
  assert.ok(bytes < 1024 * 1024, "局部提案保存却传输了 " + bytes + " 字节");
  return bytes;
}

test("126378 行工作簿经在线工具编辑、预览、放弃和采纳后正确落盘", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "xuye-large-review-"));
  // Tool storage and the real HTTP server use the same disposable SQLite database.
  process.env.XUYE_DATA = directory;
  const {server, origin} = await startServer(directory);
  const {onlineWorkspace} = await import("../server/workspace/online-files.mjs");
  const {onlineFileTools} = await import("../server/workspace/file-tools.mjs");
  const {onlineTableTool} = await import("../server/agent/table-tool.mjs");
  const {recordWorkspaceFiles} = await import("../server/workspace/generation-log.mjs");
  const {db} = await import("../server/storage.mjs");
  const executablePath = process.env.XUYE_CHROME || [chromium.executablePath(),
    "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync);
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server.exitCode == null && server.signalCode == null) {
      const ended = once(server, "exit");
      server.kill();
      await ended;
    }
    db.close();
    await rm(directory, {recursive: true, force: true});
  });
  browser = await chromium.launch(executablePath ? {executablePath} : {channel: "chrome"});
  const page = await browser.newPage({locale: "zh-CN", baseURL: origin});
  page.setDefaultTimeout(45000);
  const owner = {id: randomUUID(), title: "核账任务", type: "交互 HTML", html: "<p>核账任务</p>"};
  const oldBook = {sheets: [{id: "sheet-1", name: "Sheet1", cells: {A1: {value: "原文"}}}]};
  const oldProposal = structuredClone(oldBook);
  oldProposal.sheets[0].cells.A1.value = "旧版提案";
  const legacy = {id: randomUUID(), type: "表格", title: "升级前的待审表格", workbook: oldBook,
    externalReviews: [{workbookBase: oldBook, workbook: oldProposal}]};
  const file = ledgerFile(), baseVersion = hash(file.workbook);
  const bytes = Buffer.byteLength(JSON.stringify(file.workbook));
  // Three complete workbook copies would exceed the existing 128 MiB workspace request limit.
  assert.ok(3 * bytes > 128 * 1024 * 1024);
  t.diagnostic("原始工作簿 " + (bytes / 1024 / 1024).toFixed(2) + " MiB");
  const login = await page.request.post("/api/login", {data: {username: "qa", password: "fixture-local"}});
  assert.ok(login.ok(), await login.text());
  const initialized = await page.request.post("/api/workspace", {
    headers: {"content-type": "application/json", "content-encoding": "gzip"},
    data: gzipSync(JSON.stringify({revision: 0, data: {docs: [owner, file, legacy], folders: [], chats: []}})),
  });
  assert.ok(initialized.ok(), await initialized.text());

  const work = onlineWorkspace([owner, file], owner.id, null, {
    readImportFile(name) {
      assert.equal(name, "codes.csv");
      return Buffer.from("来源编号\n001\n002");
    },
  });
  const read = onlineFileTools(work).find(tool => tool.name === "read_online_table");
  const edit = onlineTableTool(work);
  const meta = await toolResult(read, {id: file.id});
  assert.equal(meta.sheets[0].rows, rows);
  assert.equal(meta.content_version, baseVersion);
  const oneCell = await toolResult(edit, {id: file.id, base_version: meta.content_version,
    operations: [{op: "set_cells", sheet, cells: [{cell: "C1", value: "核验状态"}]}]});
  const fill = [
    {op: "import_file", sheet, cell: "D1", path: "codes.csv"},
    {op: "fill_range", sheet, range: "C2:C" + rows, value: "已核验"},
  ];
  const stale = await edit.execute({id: file.id, base_version: baseVersion, operations: fill});
  assert.equal(stale.isError, true);
  assert.match(stale.output[0].text, /版本/);
  const updated = await toolResult(edit, {id: file.id, base_version: oneCell.content_version, operations: fill});
  assert.equal(updated.reports.at(-1).range, "D1:D3");
  assert.deepEqual(updated.sample.at(-1), { address: "C" + rows, content: "已核验" });
  const last = await toolResult(read, {id: file.id, sheet, range: "C" + rows});
  assert.equal(last.cells[0].content, "已核验");

  function savedFile() {
    const {body} = db.prepare("SELECT body FROM state WHERE id=1").get();
    return JSON.parse(body).docs.find(record => record.id === file.id);
  }
  const cell = address => page.locator('[data-cell="' + address + '"]');
  const saved = () => page.waitForFunction(() => document.querySelector("#saved")?.textContent === "已保存");
  for (const keep of [false, true]) {
    const {runId} = recordWorkspaceFiles(owner.id, work.entries, work.changes, "在账单末尾增加核验状态列");
    await page.goto("/qa/" + owner.id);
    await page.locator("#generationRuns").click();
    const restore = page.getByRole("button", {name: "恢复生成文件到目录"});
    const response = workspaceSave(page, file.id, runId, true);
    await restore.click();
    const previewBytes = await assertIncrementalSave(await response);
    assert.equal(hash(savedFile().workbook), baseVersion, "待审修改写入时原账单应逐字节一致");
    await page.goto("/qa/" + file.id);
    const bar = page.locator("#agentReview");
    if (await page.locator("#agent").isHidden()) await page.locator("#assistantToggle").click();
    await bar.waitFor();
    await page.waitForFunction(() => !document.querySelector("#adoptAgentEdit").disabled);
    assert.equal(await cell("C1").textContent(), "核验状态");
    assert.equal(await cell("C2").textContent(), "已核验");
    assert.equal(await cell("D2").textContent(), "001");
    const address = page.locator(".ss-address");
    await address.fill("C" + rows);
    await address.press("Enter");
    assert.equal(await cell("C" + rows).textContent(), "已核验");
    const save = workspaceSave(page, file.id, runId, false);
    await bar.getByRole("button", {name: keep ? "全部 Keep" : "全部 Undo"}).click();
    const resolvedBytes = await assertIncrementalSave(await save);
    t.diagnostic("预览保存 " + previewBytes + " B，" + (keep ? "采纳" : "放弃") + "保存 " + resolvedBytes + " B");
    await saved();
    await page.reload();
    await cell("A1").waitFor();
    assert.equal(await bar.isHidden(), true);
    assert.equal(await cell("C1").textContent(), keep ? "核验状态" : "");
    assert.equal(await cell("D2").textContent(), keep ? "001" : "");
    const persisted = savedFile();
    assert.equal(hash(persisted.workbook), keep ? updated.content_version : baseVersion);
    assert.ok(!persisted.externalReviews?.length);
    if (keep) {
      const {cells} = persisted.workbook.sheets[0];
      for (let row = 2; row <= rows; row++) {
        assert.equal(cells["C" + row].value, "已核验");
        assert.equal(cells["B" + row].value, row);
        assert.equal(cells["B" + row].style.numberFormat, "0.00");
        assert.equal(cells["A" + row].value, file.workbook.sheets[0].cells["A" + row].value);
      }
    }
  }
  const generated = onlineWorkspace([owner], owner.id);
  const created = generated.create({ parent_id: null, title: "新生成的明细", type: "spreadsheet" });
  const value = "交易说明".repeat(32);
  const complete = await toolResult(onlineTableTool(generated), {id: created.id, base_version: created.content_version,
    operations: [{op: "fill_range", sheet: "Sheet1", range: "A1:A100000", value}]});
  const {runId} = recordWorkspaceFiles(owner.id, generated.deliveryFiles, generated.deliveryChanges, "生成新账单");
  await page.goto("/qa/" + owner.id);
  await page.locator("#generationRuns").click();
  const save = workspaceSave(page, created.id, runId, false);
  await page.getByRole("button", {name: "恢复生成文件到目录"}).click();
  t.diagnostic("新建账单保存 " + await assertIncrementalSave(await save) + " B");
  await page.goto("/qa/" + created.id);
  await cell("A1").waitFor();
  assert.equal(await cell("A1").textContent(), value);
  const stored = JSON.parse(db.prepare("SELECT body FROM state WHERE id=1").get().body).docs.find(f => f.id === created.id);
  assert.equal(hash(stored.workbook), complete.content_version);

  await page.goto("/qa/" + legacy.id);
  const keep = page.locator("#agentReview").getByRole("button", {name: "全部 Keep"});
  if (await page.locator("#agent").isHidden()) await page.locator("#assistantToggle").click();
  await keep.waitFor();
  assert.equal(await cell("A1").textContent(), "旧版提案");
  const legacySaved = page.waitForResponse(response => response.url().endsWith("/api/workspace") &&
    response.request().method() === "POST" && JSON.parse(requestBytes(response.request())).data.docs
      .some(f => f.id === legacy.id && f.workbook?.sheets[0].cells.A1.value === "旧版提案"));
  await keep.click();
  assert.ok((await legacySaved).ok());
  await page.reload();
  await cell("A1").waitFor();
  assert.equal(await cell("A1").textContent(), "旧版提案");
  assert.ok(await page.locator("#agentReview").isHidden());
});
