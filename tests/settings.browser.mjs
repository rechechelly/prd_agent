import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { launchBrowser, savedWorkspace } from "./browser-workspace.mjs";

test("工作区增改供应商，独立切换对话、补全、语音模型并保留配置", async t => {
  const calls = [];
  const provider = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    calls.push([req.url, req.headers.authorization, body && JSON.parse(body).model]);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(req.url === "/v1/models"
      ? { data: [{ id: "alpha" }, { id: "beta" }] }
      : req.url === "/v1/completions" ? { choices:[{text:"a + b",finish_reason:"stop"}] }
      : { choices: [{ message: { role: "assistant", content: "OK" } }] }));
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => new Promise(resolve => provider.close(resolve)));
  const base = "http://127.0.0.1:" + provider.address().port + "/v1";
  const page = await savedWorkspace(t, await launchBrowser(t),
    { id: randomUUID(), title: "模型配置", type: "文档", html: "<p>试运行</p>" });
  await page.click("#workspaceSettings");
  await page.click("#models");
  await page.click("#newProvider");
  const form = page.locator("#modelForm");
  await form.locator("[name=name]").fill("测试");
  await form.locator("[name=base]").fill(base + "/chat/completions");
  await form.locator("[name=apiKey]").fill("local-test-key");
  await page.click("#discoverModels");
  await page.locator("#modelStatus").getByText(/已获取 2/).waitFor();
  assert.equal(await form.locator("[name=models]").inputValue(), "alpha\nbeta");
  await form.locator("[type=submit]").click();
  await page.locator("#providerList button").click();
  assert.equal(await form.locator("[name=apiKey]").inputValue(), "");
  assert.equal(await form.locator("[name=base]").inputValue(), base);
  await form.locator("[name=name]").fill("本地文本");
  await form.locator("[name=models]").fill("alpha\nbeta\ngamma");
  await page.click("#testModel");
  await page.locator("#modelStatus").getByText(/测试成功/).waitFor();
  assert.deepEqual(calls, [
    ["/v1/models", "Bearer local-test-key", ""],
    ["/v1/chat/completions", "Bearer local-test-key", "alpha"],
  ]);
  await form.locator("[type=submit]").click();
  await page.locator("#providerList strong").getByText("本地文本").waitFor();

  await page.click("#fimModels");
  await page.click("#newProvider");
  await form.locator("[name=name]").fill("代码与正文");
  await form.locator("[name=base]").fill(base + "/completions/");
  await form.locator("[name=apiKey]").fill("fim-test-key");
  await form.locator("[name=models]").fill("flash\ngamma");
  await page.click("#testModel");
  await page.locator("#modelStatus").getByText(/测试成功/).waitFor();
  assert.deepEqual(calls.at(-1), ["/v1/completions", "Bearer fim-test-key", "flash"]);
  await form.locator("[type=submit]").click();
  await page.locator("#providerList strong").getByText("代码与正文").waitFor();
  assert.equal(await page.locator("#providerList button").count(),1);
  await page.locator("#providerList button").click();
  assert.equal(await form.locator("[name=apiKey]").inputValue(),"");
  assert.equal(await form.locator("[name=base]").inputValue(),base);
  await page.click("#speechSettings");
  await page.click(".speechNew");
  const speech = page.locator(".speechForm");
  await speech.locator("[name=name]").fill("测试语音");
  await speech.locator("[name=endpoint]").fill(base + "/audio/transcriptions");
  await speech.locator("[name=apiKey]").fill("speech-test-key");
  await speech.locator("[name=models]").fill("voice-1");
  await speech.locator("[type=submit]").click();
  await page.locator(".speechDirectory li button").click();
  assert.equal(await speech.locator("[name=apiKey]").inputValue(), "");
  await speech.locator("[name=name]").fill("本地语音");
  await speech.locator("[name=models]").fill("voice-1\nvoice-2");
  await speech.locator("[type=submit]").click();
  await page.locator(".speechDirectory select").selectOption({ label: "本地语音 / voice-2" });
  await page.getByText(/语音模型已切换/).waitFor();
  await page.click("#closeSettings");
  if (!await page.isVisible("#agentModel")) await page.click("#assistantToggle");
  for (const [target, model] of [["agentModel", "beta"], ["completionModel", "gamma"]]) {
    await page.click("#" + target);
    if (target === "completionModel") {
      assert.deepEqual(await page.locator(".modelOptions button").allTextContents(),["flash","gamma"]);
      assert.equal(await page.locator(".modelOptions small").textContent(),base);
    }
    await page.locator(".modelPicker input").fill(model);
    await page.locator(".modelOptions").getByRole("button", { name: model, exact: true }).click();
    await page.waitForFunction(([target, model]) => document.getElementById(target).title.endsWith(model), [target, model]);
  }
  await page.reload();
  await page.locator("#editor .ProseMirror").waitFor();
  assert.equal(await page.getAttribute("#agentModel", "title"), "本地文本 · beta");
  assert.equal(await page.getAttribute("#completionModel", "title"), "代码与正文 · gamma");
  await page.click("#workspaceSettings");
  await page.click("#speechSettings");
  await page.locator(".speechDirectory select:enabled").waitFor();
  assert.equal(await page.textContent(".speechDirectory option:checked"), "本地语音 / voice-2");
  const textConfig = await (await page.request.get("/api/models")).json();
  const speechConfig = await (await page.request.get("/api/asr/providers")).json();
  assert.equal(textConfig.providers.length, 1);
  assert.equal(textConfig.fimProviders.length, 1);
  assert.equal(speechConfig.providers.length, 1);
  assert.equal(speechConfig.selection.model, "voice-2");
  assert.doesNotMatch(JSON.stringify([textConfig, speechConfig]), /test-key/);
});

test("视频与录音草稿共存，编辑和补全不泄露草稿，暂停后续录只在完成时插入一次", async t => {
  const file = { id: randomUUID(), title: "演示复盘", type: "文档", html: "<p>摘要</p><p></p><p></p><p>结论</p>" };
  const page = await savedWorkspace(t, await launchBrowser(t), file);
  const setup = await page.request.post("/api/providers/save",{ data:{
    kind:"fim", name:"测试", base:"http://127.0.0.1:1/v1", apiKey:"fixture", models:["fim"],
  }});
  assert.ok(setup.ok());
  await page.reload();
  const editor = page.locator("#editor .ProseMirror");
  await editor.waitFor();
  await page.click("#completionToggle");
  const provider = await page.request.post("/api/asr/providers/save", { data: {
    name: "模拟语音", endpoint: "ws://127.0.0.1:1/v1/realtime", models: ["voice"], apiKey: "speech-test-key",
  } });
  assert.equal(provider.ok(), true);
  const starts = [], completions = [];
  await page.route("**/api/fim", route => {
    completions.push(route.request().postDataJSON());
    return route.fulfill({ json: { text: "" } });
  });
  await page.routeWebSocket("**/api/asr/realtime", socket => {
    let sent = false;
    const send = data => socket.send(JSON.stringify(data));
    socket.onMessage(raw => {
      if (typeof raw !== "string") {
        if (sent) return;
        sent = true;
        const text = starts.length === 1 ? "临时语音" : "续录内容";
        send({ type: "text", segment: 0, text });
        send({ type: "done", segment: 0, text });
        send({ type: "done", segment: 0, text });
        return;
      }
      const msg = JSON.parse(raw);
      if (msg.type === "start") {
        starts.push([msg.model, msg.language]);
        send({ type: "ready" });
      }
      if (msg.type === "finish") send({ type: "done", final: true });
    });
  });
  // Synthetic audio and video keep the real browser capture pipeline without hardware access.
  const clip = await page.evaluate(async () => {
    const audio = new AudioContext(), tone = audio.createOscillator();
    tone.start();
    navigator.mediaDevices.getUserMedia = async () => {
      const output = audio.createMediaStreamDestination();
      tone.connect(output);
      await audio.resume();
      return output.stream;
    };
    const canvas = document.createElement("canvas");
    const stream = canvas.captureStream(20);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
    const parts = [];
    recorder.ondataavailable = event => parts.push(event.data);
    const ended = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    for (let i = 0; i < 4; i++) {
      canvas.getContext("2d").fillRect(i * 5, 0, 10, 10);
      await new Promise(resolve => setTimeout(resolve, 65));
    }
    recorder.stop();
    await ended;
    stream.getTracks().forEach(track => track.stop());
    return Array.from(new Uint8Array(await new Blob(parts).arrayBuffer()));
  });
  async function insert(index, label) {
    await editor.locator(":scope > p").nth(index).hover();
    await page.locator(".blockHandle").click();
    await page.locator(".blockMenu").getByRole("button", { name: label, exact: true }).click();
  }
  await insert(1, "语音转录");
  const draft = editor.locator(".transcriptionDraft");
  const waitText = text => page.waitForFunction(text => document.querySelector(".transcriptionDraft textarea")?.value === text, text);
  await waitText("临时语音");
  assert.equal(await draft.locator("textarea").isEditable(), false);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), insert(2, "插入视频")]);
  await chooser.setFiles({ name: "录屏.webm", mimeType: "video/webm", buffer: Buffer.from(clip) });
  await editor.locator("video[data-video-id]").waitFor();
  await editor.locator("select[data-video-speed]").selectOption("1.5");
  await editor.locator(":scope > p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("已核对");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.locator("#completionToggle").getByText("暂无可采纳的补全").waitFor();
  assert.equal(completions.length, 1);
  assert.equal(completions[0].max_tokens, 240);
  assert.match(completions[0].prompt, /结论已核对/);
  assert.doesNotMatch(JSON.stringify(completions), /临时语音/);
  assert.equal(await draft.getAttribute("data-state"), "recording");
  async function savedBody() {
    await page.waitForFunction(() => document.getElementById("saved").textContent === "已保存");
    const response = await page.request.get("/api/workspace/file", { params: { id: file.id } });
    return (await response.json()).file.html;
  }
  const interim = await savedBody();
  assert.match(interim, /摘要.*<video .*结论已核对/s);
  assert.doesNotMatch(interim, /临时语音|transcriptionDraft/);

  await draft.locator(".speechToggle").click();
  await draft.locator("textarea").fill("校对稿");
  await draft.locator("textarea").press("End");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await waitText("校对稿\t\t");
  await draft.locator("textarea").fill("校对稿");
  await draft.locator("select").selectOption("zh");
  await draft.locator(".speechToggle").click();
  await waitText("校对稿续录内容");
  assert.deepEqual(starts, [["voice", "auto"], ["voice", "zh"]]);
  assert.equal(completions.length, 1);
  await draft.locator(".speechFinish").click();
  await draft.waitFor({ state: "detached" });
  const final = await savedBody();
  assert.match(final, /摘要.*<p>校对稿续录内容<\/p>.*<video .*结论已核对/s);
  assert.equal(final.split("校对稿续录内容").length, 2);
  await page.reload();
  await editor.locator("video[data-video-id]").waitFor();
  assert.equal(await draft.count(), 0);
  assert.match(await editor.innerText(), /校对稿续录内容/);
});

test("聊天配置不会触发补全，切换同一地址的 FIM 模型会取消正在生成的建议", {timeout:20000}, async t => {
  const file = {id:randomUUID(),title:"切换补全",type:"文档",html:"<p>前缀</p>"};
  const page = await savedWorkspace(t, await launchBrowser(t), file);
  const calls = [], closed = Promise.withResolvers(), first = Promise.withResolvers();
  const server = createServer(async(req,res)=>{
    let raw = "";
    for await (const part of req) raw+=part;
    const data=JSON.parse(raw);
    calls.push({model:data.model, path:req.url});
    if(data.model==="first") {
      res.on("close",()=>closed.resolve());
      first.resolve();
      return;
    }
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{text:"第二个模型",finish_reason:"stop"}]}));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const base="http://127.0.0.1:"+server.address().port+"/v1";
  const save=async (kind,models)=>{
    const r=await page.request.post("/api/providers/save",{data:{kind,name:kind,base,apiKey:"test-only",models}});
    assert.ok(r.ok());
    return r.json();
  };
  const chat=await save("chat",["first"]);
  assert.equal(chat.selections.completion,null);
  await page.reload();
  const prose=page.locator("#editor .ProseMirror");
  await prose.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("内容");
  await page.waitForTimeout(450);
  assert.deepEqual(calls,[]);
  await page.click("#completionModel");
  await page.locator("#fimPage").waitFor();
  await page.click("#closeSettings");
  const cfg=await save("fim",["first","second"]);
  const denied=await page.request.post("/api/fim",{data:{modelId:cfg.selections.agent,prompt:"abc"}});
  assert.equal(denied.status(),409);
  const invalid=await page.request.post("/api/models/switch",{data:{id:cfg.selections.completion,scope:"agent"}});
  assert.equal(invalid.status(),409);
  const legacy=await page.request.post("/api/agent",{data:{mode:"complete",doc:file.id,before:"test"}});
  assert.equal(legacy.status(),400);
  await page.waitForFunction(()=>document.querySelector("#saved").textContent==="已保存");
  await page.reload();
  await prose.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await first.promise;
  await page.locator(".completionPending").waitFor();
  await page.click("#completionModel");
  await page.locator(".modelOptions").getByRole("button",{name:"second"}).click();
  await page.waitForFunction(()=>document.querySelector("#completionModel").title.endsWith("second"));
  await closed.promise;
  assert.equal(await page.locator(".completionAddition").count(),0);
  await prose.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.locator(".completionAddition").filter({hasText:"第二个模型"}).waitFor();
  assert.deepEqual(calls,[{model:"first",path:"/v1/completions"},{model:"second",path:"/v1/completions"}]);
  const saved=await (await page.request.get("/api/models")).json();
  assert.equal(saved.selections.agent,chat.selections.agent);
  assert.equal(saved.selections.completion,cfg.fimProviders[0].models[1].id);
});
