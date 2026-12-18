import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

async function workspace(t, docs, folders = []) {
  const page = await savedWorkspace(t, await launchBrowser(t), docs[0]);
  const { revision } = await (await page.request.get("/api/workspace")).json();
  const saved = await page.request.post("/api/workspace", { data: {
    revision, data: { docs, folders, chats: [], completionEnabled: false },
  } });
  assert.ok(saved.ok(), await saved.text());
  await page.reload();
  await page.locator("#tree .active").waitFor();
  return page;
}

test("目录按文件名即时搜索四类文件，按路径区分折叠目录下的同名文件", async t => {
  const folder = { id: randomUUID(), type: "文件夹", title: "需求文档" };
  const parent = { id: randomUUID(), title: "互联网业务", type: "文档", html: "<p>资源包</p>" };
  const name = "工作台-资源包改造";
  const page = await workspace(t, [
    parent,
    { id: randomUUID(), title: name, type: "文档", parent: folder.id, html: "<p>旧版需求</p>" },
    { id: randomUUID(), title: name, type: "文档", parent: parent.id, html: "<p>新版需求</p>" },
    { id: randomUUID(), title: "资源包", type: "画布", scene: [] },
    { id: randomUUID(), title: "资源包-用量", type: "表格",
      workbook: { sheets: [{id:"usage", name:"用量", cells:{}}] } },
    { id: randomUUID(), title: "资源包-PRD.html", type: "交互 HTML", html: "<b>原型</b>" },
  ], [folder]);
  const search = page.getByRole("searchbox", { name: "搜索文件名" });
  const rows = page.locator("#directoryResults button");
  const requests = [];
  page.on("request", req => {
    if (req.url().includes("/api/workspace/")) requests.push(req.url());
  });
  await search.click();
  await page.keyboard.insertText("资源包");
  assert.equal(await rows.count(), 5);
  assert.equal(await rows.first().innerText(), "资源包");
  assert.equal(await page.locator("#tree").isVisible(), false);
  await page.keyboard.insertText("改");
  assert.equal(await rows.count(), 2);
  await search.fill("ＰｒＤ");
  assert.equal(await rows.innerText(), "资源包-PRD.html");
  await search.press("ArrowDown");
  assert.ok(await rows.evaluate(el => el === document.activeElement));
  await page.keyboard.press("ArrowUp");
  assert.ok(await search.evaluate(el => el === document.activeElement));
  await search.fill("需求文档");
  assert.equal(await page.locator("#directoryResults").innerText(), "未找到匹配的文件");
  await search.fill("工资改");
  assert.equal(await rows.count(), 2);
  assert.deepEqual(requests, []);
  await rows.filter({ hasText: parent.title }).click();
  await page.locator("#editor").getByText("新版需求").waitFor();
  assert.equal(await search.inputValue(), "工资改");
  assert.equal(await page.locator("#directoryResults .active small").innerText(), parent.title);
  await page.getByRole("button", { name: "清空搜索" }).click();
  assert.equal(await search.inputValue(), "");
  assert.equal(await page.locator("#tree").isVisible(), true);
  assert.equal(await page.locator('#tree [title="需求文档"]').getAttribute("aria-expanded"), "false");
  assert.equal(requests.some(url => url.endsWith("/directory")), false);
});

test("搜索结果滚动加载，清空恢复目录，手机端先退出搜索再关闭目录", async t => {
  const page = await workspace(t, Array.from({ length: 180 }, (_, i) => ({
    id: randomUUID(), type: "文档", title: "API 用量 " + i, html: "<p></p>",
  })));
  const tree = page.locator("#tree");
  await tree.evaluate(el => el.scrollTop = 280);
  const search = page.locator("#fileNameSearch");
  await search.fill("用量 api");
  assert.equal(await page.locator("#fileMatchCount").innerText(), "180");
  const results = page.locator("#directoryResults");
  await results.evaluate(el => el.scrollTop = el.scrollHeight);
  await results.getByText("API 用量 80", {exact:true}).waitFor({state:"attached"});
  await search.press("Escape");
  assert.equal(await tree.evaluate(el => el.scrollTop), 280);
  await page.setViewportSize({width:390, height:780});
  await page.click("#menu");
  await search.fill("API");
  await search.press("Escape");
  assert.equal(await tree.isVisible(), true);
  await search.press("Escape");
  assert.equal(await search.isVisible(), false);
  await page.evaluate(() => localStorage.setItem("papersail.language", "en"));
  await page.reload();
  await page.click("#menu");
  await page.getByRole("searchbox", {name:"Search files"}).fill("missing");
  assert.equal(await results.innerText(), "No matching files");
  assert.ok(await page.locator("#directorySearch").evaluate(el => el.scrollWidth <= el.clientWidth));
});
