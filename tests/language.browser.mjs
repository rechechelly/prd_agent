import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

async function switchTo(page, language) {
  await Promise.all([page.waitForEvent("load"), page.click("#languageSwitch")]);
  await page.waitForFunction(value => document.documentElement.lang === value, language);
}

test("switch interface language without translating file titles, text, or typed edits", async t => {
  const browser = await launchBrowser(t);
  const file = {id:randomUUID(), type:"文档", title:"工作区设置", html:"<p>新建文件</p>"};
  const page = await savedWorkspace(t, browser, file);
  const editor = page.locator("#editor [contenteditable=true]").first();
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" trial");
  await switchTo(page, "en");
  await editor.waitFor();
  assert.equal(await editor.innerText(), "新建文件 trial");
  assert.equal(await page.inputValue("#title"), file.title);
  assert.equal((await page.innerText("#workspaceSettings")).trim(), "Workspace settings");
  assert.equal(await page.locator("#agentContextInfo").count(), 0);
  assert.equal(await page.locator("#agentModel, #agentContextWindow, #attachContext, #askForm .send").count(), 4);
  assert.match(await page.getAttribute("#attachContext", "title"), /CSV or TSV/);
  assert.match(await page.getAttribute("#chatFiles", "accept"), /\.csv,\.tsv/);
  await page.setInputFiles("#chatFiles", [
    { name:"Sales.csv", mimeType:"text/csv", buffer:Buffer.from("id,price\n1,100") },
    { name:"Users.tsv", mimeType:"text/tab-separated-values", buffer:Buffer.from("id\tname\n1\tUser") },
  ]);
  await page.locator("#references .ref").nth(1).waitFor({state:"attached"});
  assert.match(await page.textContent("#references"), /Sales\.csv.*Users\.tsv/);
  await page.click("#workspaceSettings");
  await page.click("#agentSettings");
  await page.locator("#agentToolList dd").first().waitFor();
  for (const width of [320, 390]) {
    await page.setViewportSize({width, height:800});
    assert.ok(await page.locator("#settingsDialog").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  await page.setViewportSize({width:1500, height:950});
  await page.click("#closeSettings");
  if (!await page.isVisible("#languageSwitch")) await page.click("#menu");
  await switchTo(page, "zh-CN");
  await editor.waitFor();
  assert.equal(await editor.innerText(), "新建文件 trial");
  assert.equal((await page.innerText("#workspaceSettings")).trim(), "工作区设置");

  const guest = await browser.newPage({locale:"en-US", viewport:{width:320, height:650}});
  await guest.goto(new URL(page.url()).origin);
  assert.equal(await guest.title(), "Sign in to PaperSail");
  await switchTo(guest, "zh-CN");
  assert.equal(await guest.title(), "登录 PaperSail");
});
