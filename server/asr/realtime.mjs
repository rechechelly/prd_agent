import { WebSocketServer, WebSocket } from "ws";
import { speechConfig } from "./providers.mjs";
import { realtimeStream, rollingStream } from "./streams.mjs";

function speechSession(socket) {
  let stream, connect, streamReady = false, ready = false, finishing = false, closed = false, queuedBytes = 0, nextId = 0, finishTimeout;
  let native = false;
  const segments = [];
  let alive = true;
  const cleanup = () => {
    if (closed) return;
    closed = true; clearTimeout(startTimeout); clearTimeout(finishTimeout); clearInterval(heartbeat); stream?.close();
    segments.length = 0;
  };
  const emit = data => {
    if (closed || socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 256000) { cleanup(); socket.terminate(); return; }
    socket.send(JSON.stringify(data));
  };
  const fail = error => {
    if (closed) return;
    emit({ type: "error", error: error.message }); cleanup(); socket.close(1011);
  };
  const complete = () => {
    emit({ type: "done", final: true }); cleanup(); socket.close(1000);
  };
  function pump() {
    if (!ready || closed) return;
    const segment = segments[0];
    if (!segment) { if (finishing) complete(); return; }
    if (!stream) { connect(); return; }
    if (!streamReady || segment.sentEnd) return;
    for (const chunk of segment.chunks) { queuedBytes -= chunk.length; stream.append(chunk); }
    segment.chunks.length = 0;
    if (segment.ended) { segment.sentEnd = true; stream.end(); }
  }
  const startTimeout = setTimeout(() => fail(Error("语音连接初始化超时")), 10000);
  const heartbeat = setInterval(() => {
    if (!alive) { cleanup(); socket.terminate(); return; }
    alive = false; socket.ping();
  }, 15000);
  socket.on("pong", () => { alive = true; });
  socket.on("close", cleanup);
  socket.on("error", cleanup);
  socket.on("message", (bytes, binary) => {
    if (closed) return;
    try {
      if (binary) {
        if (!ready || finishing) throw Error("当前语音连接尚未就绪或已经结束");
        if (!bytes.length || bytes.length % 2 || bytes.length > 32000)
          throw Error("需要 16kHz 单声道 PCM16 音频片段");
        let segment = segments.at(-1);
        if (!segment || segment.ended) {
          segment = { id: nextId++, chunks: [], size: 0, ended: false, sentEnd: false };
          segments.push(segment);
        }
        segment.size += bytes.length; queuedBytes += bytes.length;
        if (segment.size > 480000 || queuedBytes > 960000 || segments.length > 16)
          throw Error("语音处理暂时跟不上录音速度，请暂停后继续");
        segment.chunks.push(bytes);
        pump(); return;
      }
      const item = JSON.parse(bytes.toString());
      if (item.type === "start") {
        if (connect) throw Error("语音连接已开始");
        if (!["auto", "zh", "en", "ja"].includes(item.language)) throw Error("不支持的转录语言");
        const config = speechConfig(item);
        native = item.language === "auto" && new URL(config.endpoint).pathname.endsWith("/realtime");
        clearTimeout(startTimeout);
        const events = {
          ready() {
            streamReady = true;
            if (!ready) {
              ready = true;
              emit({ type: "ready", transport: native ? "realtime" : "rolling", sampleRate: 16000 });
            }
            pump();
          },
          text(text) { const segment = segments[0]; if (segment) emit({ type: "text", segment: segment.id, text }); },
          done(text) {
            const segment = segments.shift();
            if (segment) emit({ type: "done", segment: segment.id, text, final: false });
            if (native) {
              stream.close();
              stream = undefined;
              streamReady = false;
            }
            pump();
          },
          error: fail,
        };
        // Each realtime connection receives exactly one segment of microphone audio.
        connect = () => { stream = native ? realtimeStream(config, events) : rollingStream(config, item.language, events); };
        connect();
      } else if (item.type === "end" || item.type === "finish") {
        if (!ready || finishing) throw Error("当前语音连接尚未就绪或已经结束");
        const segment = segments.at(-1);
        if (segment) segment.ended = true;
        finishing = item.type === "finish";
        if (finishing) finishTimeout = setTimeout(() => fail(Error("语音收尾超时，已识别文字仍保留在草稿中")), 30000);
        pump();
      } else throw Error("无法识别的语音消息");
    } catch (error) { fail(error); }
  });
}

export function attachSpeechRealtime(server, { origin, authenticate, throttle }) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 32000, perMessageDeflate: false });
  const active = new Map();
  server.on("upgrade", (req, socket, head) => {
    try {
      if (new URL(req.url, origin).pathname !== "/api/asr/realtime") throw { status: 404 };
      if (req.headers.origin !== new URL(origin).origin) throw { status: 403 };
      const owner = authenticate(req.headers.cookie);
      if (!owner) throw { status: 401 };
      throttle("asr-socket:" + owner, 30, 60000);
      if ((active.get(owner) || 0) >= 3) throw { status: 429 };
      sockets.handleUpgrade(req, socket, head, connection => {
        active.set(owner, (active.get(owner) || 0) + 1);
        connection.on("close", () => {
          const count = (active.get(owner) || 1) - 1;
          if (count) active.set(owner, count); else active.delete(owner);
        });
        speechSession(connection);
      });
    } catch (error) {
      const status = error.status || 400;
      socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
  });
  server.on("close", () => { for (const socket of sockets.clients) socket.terminate(); sockets.close(); });
}
