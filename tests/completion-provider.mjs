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
      const lines = body.prompt.split("\n");
      const table = lines.at(-1) === "Result: {";
      const data = table ? JSON.parse(lines.at(-2)) :
        JSON.parse(lines[0].slice(lines[0].indexOf("{"), lines[0].lastIndexOf("}")+1));
      const input = table ? {title:data.title,cellContext:data,previousSuggestion:data.previousSuggestion} :
        {...data,before:lines.slice(1).join("\n"),after:body.suffix};
      calls.push({ input, body, path:req.url });
      if (pending === undefined || req.url !== "/v1/completions" || body.messages || body.tools ||
          req.headers.authorization !== "Bearer local-fixture" || body.model !== "completion")
        return res.writeHead(500).end("Unexpected model request");
      const output = typeof pending === "function" ? await pending(input) : pending;
      const text = typeof output === "string" ? output : JSON.stringify(output).slice(1,-1);
      res.writeHead(200, { "Content-Type":"application/json" }).end(JSON.stringify({
        choices:[{ text, finish_reason:"stop" }],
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
    kind:"fim", name:"Fixture", base:"http://127.0.0.1:" + server.address().port + "/v1",
    apiKey:"local-fixture", models:["completion"],
  } });
  assert.ok(config.ok(), await config.text());
  const { revision } = await (await page.request.get("/api/workspace")).json();
  const seed = await page.request.post("/api/workspace", { data:{
    revision, data:{ docs, folders:[], chats:[], completionEnabled:false },
  } });
  assert.ok(seed.ok(), await seed.text());
  await page.goto("/qa/" + docs[0].id);

  function next(output) {
    assert.equal(reply,undefined);
    reply = output;
    triggers++;
  }
  async function complete(output, trigger, expectedStatus = 200) {
    next(output);
    const response = page.waitForResponse(r => r.url().endsWith("/api/fim") && r.request().method() === "POST");
    if (trigger) await trigger();
    else {
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
    }
    const res = await response;
    assert.equal(res.status(), expectedStatus, await res.text());
    assert.equal(calls.length, triggers, "Exactly one provider request per double Tab");
    const client = res.request().postDataJSON(), call = calls.at(-1);
    assert.deepEqual(Object.keys(call.body).sort(),
      ["max_tokens","model","prompt","stop","stream","suffix","temperature"].filter(k=>k!=="stop" || client.stop).sort());
    assert.equal(call.body.prompt, client.prompt);
    assert.equal(call.body.suffix, client.suffix);
    assert.equal(call.body.stream, false);
    assert.ok(docs.every(doc => !JSON.stringify(client).includes(doc.id)));
    await page.locator(".completionPending").waitFor({state:"detached"});
    return { ...call, result:await res.json() };
  }
  return { calls, complete, next };
}

export function cellMap(cells) {
  return Object.fromEntries(cells.map(({cell, value, formula}) => [cell, formula ?? value]));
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
