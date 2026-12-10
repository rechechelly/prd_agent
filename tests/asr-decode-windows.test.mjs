import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";
import { decodeWindows } from "../server/asr/decode-windows.mjs";
import { realtimeStream } from "../server/asr/streams.mjs";

const { WebSocketServer } = createRequire(new URL("../server/package.json", import.meta.url))("ws");
const header = "language Chinese<asr_text>";
const first = "今天早上，我买了苹果。";
const next = "中午和朋友一起吃面。";
const repeatedWindow = header + first + "\n" + header + first + next;

test("incremental overlapping windows update the same utterance and preserve spoken repetitions", () => {
  for (const delta of ["", "language", "language Chinese", header, header + "今天早上", header + first])
    assert.equal(decodeWindows(header + first + "\n" + delta, true).text.trimEnd(), first);
  assert.deepEqual(decodeWindows(repeatedWindow, true), { text: first + next, multiple: true });
  assert.equal(decodeWindows(header + "第一段。我看见蓝天。" + "\n" + header + "我看见蓝天，也看见白云。").text,
    "第一段。我看见蓝天，也看见白云。");
  assert.equal(decodeWindows(header + first.repeat(2)).text, first.repeat(2));
  assert.equal(decodeWindows(first + "\n" + first).text, first + "\n" + first);
  assert.equal(decodeWindows("language", true).text, "");
});

async function replay(t, raw, responseText, status = 200) {
  const urls = [];
  const fixture = Buffer.from([0x12, 0, 0x34, 0, 0x56, 0]);
  const service = createServer(async (req, res) => {
    const bytes = [];
    for await (const part of req) bytes.push(part);
    const multipart = Buffer.concat(bytes);
    const offset = multipart.indexOf("RIFF");
    assert.ok(offset >= 0);
    assert.deepEqual(multipart.subarray(offset + 44, offset + 44 + fixture.length), fixture);
    urls.push(req.url);
    if (status === "timeout") return;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ text: responseText }));
  });
  const ws = new WebSocketServer({ server: service });
  ws.on("connection", peer => {
    const audio = [];
    peer.send(JSON.stringify({ type: "session.created" }));
    peer.on("message", payload => {
      const event = JSON.parse(payload);
      if (event.type === "input_audio_buffer.append") audio.push(Buffer.from(event.audio, "base64"));
      if (!event.final) return;
      assert.deepEqual(Buffer.concat(audio), fixture);
      for (const delta of raw.split(/(?=\n)/))
        peer.send(JSON.stringify({ type: "transcription.delta", delta }));
      peer.send(JSON.stringify({ type: "transcription.done", text: raw }));
      peer.close();
    });
  });
  service.listen(0, "127.0.0.1"); await once(service, "listening");
  t.after(() => { ws.close(); service.closeAllConnections(); service.close(); });
  const config = { model: "synthetic", secret: "test", endpoint: "ws://127.0.0.1:" + service.address().port + "/v1/realtime" };
  const previews = [];
  let stream;
  const text = await new Promise((resolve, reject) => {
    stream = realtimeStream(config, {
      ready() { stream.append(fixture.subarray(0, 2)); stream.append(fixture.subarray(2)); stream.end(); },
      text(value) { previews.push(value); },
      done: resolve, error: reject,
    });
    t.after(() => stream.close());
  });
  return { urls, text, previews };
}

test("multi-window final uses one authoritative whole-utterance result, including true repetitions", async t => {
  const spoken = first + next + first;
  const { urls, text, previews } = await replay(t, repeatedWindow, spoken);
  assert.deepEqual(urls, ["/v1/audio/transcriptions"]);
  assert.equal(text, spoken);
  assert.deepEqual(previews, [first, first + next]);
});

test("WebSocket-only providers settle the aligned transcript when clip transcription is unavailable", async t => {
  const { urls, text } = await replay(t, repeatedWindow, "", 404);
  assert.equal(urls.length, 1);
  assert.equal(text, first + next);
});

test("an unresponsive clip endpoint settles the realtime result", { timeout: 9000 }, async t => {
  const { urls, text } = await replay(t, repeatedWindow, "", "timeout");
  assert.equal(urls.length, 1);
  assert.equal(text, first + next);
});

test("a successful but empty clip response preserves the realtime transcript", async t => {
  const { urls, text } = await replay(t, repeatedWindow, "   ");
  assert.equal(urls.length, 1);
  assert.equal(text, first + next);
});

test("single-window utterances settle directly without an extra request", async t => {
  const { urls, text } = await replay(t, header + first.repeat(2), "");
  assert.deepEqual(urls, []);
  assert.equal(text, first.repeat(2));
});
