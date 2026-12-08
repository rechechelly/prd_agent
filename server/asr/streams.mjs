import WebSocket from "ws";
import { transcript, transcribe } from "./transcribe.mjs";

export function realtimeStream(config, events) {
  const url = new URL(config.endpoint);
  url.protocol = url.protocol === "http:" ? "ws:" : url.protocol === "https:" ? "wss:" : url.protocol;
  url.searchParams.set("model", config.model);
  const socket = new WebSocket(url, { headers: { Authorization: "Bearer " + config.secret },
    handshakeTimeout: 15000, maxPayload: 256000, followRedirects: false });
  let started = false, ended = false, closed = false, raw = "", timeout, alive = true;
  const close = () => {
    if (closed) return;
    closed = true; clearTimeout(timeout); clearInterval(heartbeat); socket.terminate();
  };
  const fail = message => { if (!closed) { close(); events.error(Error(message)); } };
  const send = data => {
    if (closed) return;
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 1024 * 1024)
      return fail("语音连接拥堵，请暂停后重试");
    socket.send(JSON.stringify(data));
  };
  const heartbeat = setInterval(() => {
    if (!alive) return fail("实时语音连接已中断，请重新开始");
    if (socket.readyState === WebSocket.OPEN) { alive = false; socket.ping(); }
  }, 15000);
  socket.on("pong", () => { alive = true; });
  timeout = setTimeout(() => fail("连接实时语音接口超时"), 15000);
  socket.on("message", bytes => {
    if (closed) return;
    try {
      const item = JSON.parse(bytes.toString());
      if (item.type === "session.created") {
        clearTimeout(timeout);
        send({ type: "session.update", model: config.model });
        events.ready();
      } else if (item.type === "transcription.delta" && started && typeof item.delta === "string") {
        raw += item.delta;
        if (raw.length > 100000) return fail("单次语音文本过长，请暂停后继续");
        events.text(transcript(raw));
      } else if (item.type === "transcription.done" && started) {
        if (!ended) return fail("实时语音接口提前结束了转录，请重新开始");
        clearTimeout(timeout);
        const text = transcript(typeof item.text === "string" ? item.text : raw, true);
        started = false; ended = false; raw = "";
        events.done(text);
      } else if (item.type === "error") fail("实时转录失败，请检查语音模型配置");
    } catch { fail("实时语音接口返回了无效数据"); }
  });
  socket.on("error", () => fail("无法连接实时语音接口，请检查地址、密钥和网络"));
  socket.on("close", () => fail("实时语音连接提前断开，已识别文字仍保留在草稿中"));
  return {
    append(audio) {
      if (!started) { started = true; send({ type: "input_audio_buffer.commit" }); }
      send({ type: "input_audio_buffer.append", audio: audio.toString("base64") });
    },
    end() {
      ended = true;
      send({ type: "input_audio_buffer.commit", final: true });
      timeout = setTimeout(() => fail("语音转录超时，已识别文字仍保留在草稿中"), 30000);
    },
    close,
  };
}

export function rollingStream(config, language, events) {
  const controller = new AbortController();
  let chunks = [], size = 0, requested = 0, ended = false, busy = false, displayed = "", request;
  const close = () => { controller.abort(); clearInterval(timer); chunks = []; };
  async function update() {
    if (controller.signal.aborted || busy || !size || requested === size ||
      (!ended && size - requested < 32000)) return;
    const audio = Buffer.concat(chunks, size);
    requested = size; busy = true; request = new AbortController();
    try {
      const signal = AbortSignal.any([controller.signal, request.signal]);
      const text = await transcribe(config, audio, language, signal, text => {
        if (controller.signal.aborted || text.length < displayed.length) return;
        displayed = text; events.text(text);
      });
      if (controller.signal.aborted) return;
      displayed = text; events.text(text);
      if (ended && size === requested) {
        chunks = []; size = requested = 0; ended = false; displayed = "";
        events.done(text);
      }
    } catch (error) {
      if (!controller.signal.aborted && !request.signal.aborted) {
        close(); events.error(Error(error.name === "TimeoutError" ? "语音转录超时，已识别文字仍保留在草稿中" : error.message));
      }
    } finally { busy = false; if (!controller.signal.aborted) void update(); }
  }
  const timer = setInterval(() => void update(), 250);
  queueMicrotask(() => { if (!controller.signal.aborted) events.ready(); });
  return {
    append(audio) {
      size += audio.length; chunks.push(audio);
      if (size > 480000) { close(); events.error(Error("语音片段超过 15 秒，请暂停后继续")); }
    },
    end() {
      ended = true;
      if (busy && requested < size) request.abort();
      if (!busy && requested === size && size) {
        const text = displayed;
        chunks = []; size = requested = 0; ended = false; displayed = "";
        events.done(text);
      } else void update();
    },
    close,
  };
}
