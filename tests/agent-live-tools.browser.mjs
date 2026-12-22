import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

test("实时进度按任务更新，停止子任务保留整体暂停和执行记录", { timeout: 15000 }, async t => {
  const file = { id: randomUUID(), title: "数据清洗", type: "文档", html: "<p>测试</p>" };
  const page = await savedWorkspace(t, await launchBrowser(t), file);
  await page.route("**/api/agent/queue", route => {
    const input = route.request().postDataJSON();
    return route.fulfill({ json: { items: input.action === "add" ? [input] : [], running: null } });
  });
  await page.route("**/api/agent/stop-tool", route => route.fulfill({ json: { status: "stopping" } }));
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = (url, options) => {
      if (url !== "./api/agent") return original(url, options);
      window.sent = JSON.parse(options.body);
      const stream = new ReadableStream({ start(controller) {
        const emit = (type, data) => controller.enqueue(new TextEncoder().encode(JSON.stringify({ type, data }) + "\n"));
        const task = { taskId: 23, name: "bash", status: "running", startedAt: Date.now(), canStop: true };
        for (let i = 0; i < 300; i++)
          emit("progress", { canPause: true, liveTools: [{ ...task, output: "step " + i }] });
        window.finish = () => {
          emit("progress", { liveTools: [] });
          emit("result", { answer: "已结束", toolCalls: [{ name: "bash", status: "interrupted" }] });
          controller.close();
        };
      } });
      return Promise.resolve(new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } }));
    };
  });
  await page.locator("#question .ProseMirror").fill("执行任务");
  await page.locator("#askForm .send").click();
  const panel = page.locator("#agentLiveTools");
  await panel.getByText("step 299").waitFor();
  const input = await page.evaluate(() => window.sent);
  const pause = page.locator("#agentTaskBar").getByRole("button", { name: "暂停" });
  await pause.waitFor();
  await page.locator("#newChat").click();
  await panel.waitFor({ state: "hidden" });
  await page.locator(".sessionTab:not(.current) [role=tab]").click();
  const stop = panel.getByRole("button", { name: /停止此任务.*bash/ });
  const sent = page.waitForRequest(r => r.url().endsWith("/api/agent/stop-tool"));
  await stop.click();
  assert.deepEqual((await sent).postDataJSON(), {
    doc: file.id, chatId: input.chatId, attemptId: input.attemptId, taskId: 23,
  });
  assert.ok(await stop.isDisabled());
  assert.ok(await pause.isEnabled());
  await page.evaluate(() => window.finish());
  await panel.waitFor({ state: "hidden" });
  await page.locator(".chatToolCalls > summary").click();
  await page.locator(".toolTraceRow").getByText("bash · 已中断").waitFor();
});

test("active tasks in a second window keep the chat and Pause control independent of single-task stops", { timeout: 20000 }, async t => {
  const file = { id: randomUUID(), title: "Prototype", type: "交互 HTML", html: "<p>Preview</p>" };
  const page = await savedWorkspace(t, await launchBrowser(t), file);
  await page.setViewportSize({ width: 390, height: 740 });
  await page.evaluate(() => localStorage.setItem("papersail.language", "en"));
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const parent = { taskId: 4, name: "worker", startedAt: Date.now() - 16000, status: "waiting", canStop: false };
  const child = { taskId: 7, parentTaskId: 4, name: "check_script", startedAt: Date.now() - 4000,
    status: "running", canStop: true, output: "A".repeat(500) + "\n<img src=x> step one" };
  const run = { requestId: randomUUID(), attemptId: randomUUID(), fileId: file.id, liveTools: [parent, child] };
  let chatId, calls = [];
  await page.route("**/api/agent/queue", route => {
    const request = route.request().postDataJSON();
    chatId ||= request.chatId;
    return route.fulfill({ json: { items: [], running: chatId === request.chatId ? run : null } });
  });
  await page.route("**/api/agent/stop-tool", route => {
    calls.push(route.request().postDataJSON());
    if (calls.length === 1) return route.fulfill({ status: 409, json: { error: "Try again" } });
    run.liveTools = [parent];
    return route.fulfill({ json: { status: "stopping" } });
  });
  await page.reload();
  await page.locator("#assistantToggle").click();
  const panel = page.locator("#agentLiveTools");
  const pause = page.locator("#agentTaskBar").getByRole("button", { name: "Pause" });
  await pause.waitFor();
  await panel.getByText("Active tasks · 2").waitFor();
  const row = panel.locator("li[data-parent='4']");
  assert.equal(await row.locator("pre").innerText(), "<img src=x> step one");
  assert.equal(await panel.locator("img").count(), 0);
  assert.match(await row.locator("time").innerText(), /^\d+ s$/);
  assert.equal(await panel.getByRole("button").count(), 1);
  assert.ok(await panel.evaluate(el => el.scrollWidth === el.clientWidth));
  const stop = row.getByRole("button", { name: /Stop this task.*check_script/ });
  await stop.focus();
  child.output = "step two";
  await row.getByText("step two").waitFor();
  assert.ok(await stop.evaluate(el => el === document.activeElement));
  await stop.click();
  await page.getByText("Try again", { exact: true }).waitFor();
  await stop.click();
  await panel.getByText("Active tasks · 1").waitFor();
  assert.deepEqual(calls, Array(2).fill({ doc: file.id, chatId, attemptId: run.attemptId, taskId: 7 }));
  assert.ok(await pause.isEnabled());
  await page.locator("#newChat").click();
  await panel.waitFor({ state: "hidden" });
  await pause.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
});
