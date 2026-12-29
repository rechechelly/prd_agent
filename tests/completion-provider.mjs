import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

// Keep the real completion route, prompt and validator. Substitute only the provider.
export async function mockCompletionProvider(t, page, docs) {
  const calls = [];
  let reply, triggers = 0;
  const server = createServer(async (req, res) => {
    const pending = reply;
    reply = undefined;
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const content = body.messages.at(-1).content;
      const input = JSON.parse(Array.isArray(content) ? content[0].text : content);
      const images = Array.isArray(content) ? content.slice(1).map(item => item.image_url.url) : [];
      calls.push({ input, images, tools:body.tools, choice:body.tool_choice, parallel:body.parallel_tool_calls });
      if (pending === undefined || req.url !== "/v1/chat/completions")
        return res.writeHead(500).end("Unexpected model request");
      const output = typeof pending === "function" ? pending(input) : pending;
      const file = Array.isArray(output);
      const tool = { name:input.cellContext?.sheet ? "edit_online_table" : "edit_online_doc",
        arguments:JSON.stringify({ id:input.id, ...(file ? { list:output } : output) }) };
      const message = { role:"assistant", content:null, tool_calls:[{ id:"edit", type:"function", function:tool }] };
      res.writeHead(200, { "Content-Type":"application/json" }).end(JSON.stringify({
        choices:[{ message, finish_reason:"tool_calls" }],
      }));
    } catch (error) {
      res.writeHead(500).end(error.message);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.equal(calls.length, triggers, "Exactly one provider request per double Tab");
  });
  const config = await page.request.post("/api/providers/save", { data:{
    name:"Fixture", base:"http://127.0.0.1:" + server.address().port + "/v1",
    apiKey:"local-fixture", models:["completion"],
  } });
  assert.ok(config.ok(), await config.text());
  const { revision } = await (await page.request.get("/api/workspace")).json();
  const seed = await page.request.post("/api/workspace", { data:{
    revision, data:{ docs, folders:[], chats:[], completionEnabled:false },
  } });
  assert.ok(seed.ok(), await seed.text());
  await page.goto("/qa/" + docs[0].id);

  async function complete(output, expectedStatus = 200) {
    reply = output;
    triggers++;
    const response = page.waitForResponse(r => r.url().endsWith("/api/agent") && r.request().method() === "POST");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const res = await response;
    assert.equal(res.status(), expectedStatus, await res.text());
    assert.equal(calls.length, triggers, "Exactly one provider request per double Tab");
    assert.equal(calls.at(-1).choice, "required");
    assert.equal(calls.at(-1).parallel, false);
    return { ...calls.at(-1), result:await res.json(), trigger:res.request().postDataJSON().trigger };
  }
  return { calls, complete };
}

export async function completionMedia(page) {
  // Use real WebM uploads so reloading the editor also exercises its player node views.
  const { images, bytes } = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 80;
    canvas.height = 48;
    const context = canvas.getContext("2d");
    const stream = canvas.captureStream(20);
    const recorder = new MediaRecorder(stream, { mimeType:"video/webm;codecs=vp8" });
    const chunks = [], images = [];
    recorder.ondataavailable = e => chunks.push(e.data);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    for (const color of ["red", "blue", "green"]) {
      context.fillStyle = color;
      context.fillRect(0, 0, canvas.width, canvas.height);
      images.push(canvas.toDataURL());
      await new Promise(resolve => setTimeout(resolve, 85));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    return { images, bytes:Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())) };
  });
  const videos = [];
  for (let i = 0; i < 2; i++) {
    const response = await page.request.post("/api/videos", {
      data:Buffer.from(bytes), headers:{ "Content-Type":"video/webm" },
    });
    assert.ok(response.ok(), await response.text());
    videos.push((await response.json()).id);
  }
  return { images, videos };
}

export async function savedDocument(page, id) {
  await page.waitForFunction(() => document.querySelector("#saved").textContent === "已保存");
  const response = await page.request.get("/api/workspace/file", { params:{ id } });
  assert.ok(response.ok(), await response.text());
  return (await response.json()).file.html;
}
