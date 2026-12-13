import { ui } from "../../i18n.js";
import { microphone, speechFrames } from "./audio";

export async function startRecognition({ config, threshold, level, partial, settled, failed, signal }) {
  if (signal.aborted) throw signal.reason;
  const url = new URL("./api/asr/realtime", document.baseURI);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url);
  let lastSettledSegment = -1;
  let stopMic = () => {}, closed = false, finishing = false, finishTimeout;
  let resolveReady, rejectReady, resolveDone, rejectDone;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
  // A disconnect may precede the user's click on Finish.
  void done.catch(() => {});
  const connectTimeout = setTimeout(() => fail(Error(ui("连接语音服务超时，请稍后重试"))), 20000);
  const abort = () => close(signal.reason || new DOMException(ui("已暂停转录"), "AbortError"));
  function close(error) {
    if (closed) return;
    closed = true; clearTimeout(connectTimeout); clearTimeout(finishTimeout);
    stopMic(); level(0); signal.removeEventListener("abort", abort); socket.close();
    if (error) { rejectReady(error); rejectDone(error); } else resolveDone();
  }
  function fail(error) {
    if (closed) return;
    close(error); failed(error);
  }
  function send(data) {
    if (closed) return;
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 960000) {
      fail(Error(ui("语音连接暂时跟不上录音，已暂停收音，请稍后继续"))); return;
    }
    socket.send(data);
  }
  signal.addEventListener("abort", abort, { once: true });
  socket.onopen = () => send(JSON.stringify({ type:"start", ...config }));
  socket.onerror = () => fail(Error(ui("无法连接语音服务，请检查网络和工作区语音模型设置")));
  socket.onclose = () => { if (!closed) fail(Error(ui("语音连接已断开，已识别文字仍保留在草稿中"))); };
  socket.onmessage = event => {
    if (closed) return;
    try {
      const item = JSON.parse(event.data);
      if (item.type === "ready") { clearTimeout(connectTimeout); resolveReady(); }
      else if (item.type === "done" && item.final) close();
      else if (item.type === "text" || item.type === "done") {
        if (!Number.isInteger(item.segment) || typeof item.text !== "string") throw Error();
        if (item.segment <= lastSettledSegment) return;
        if (item.type === "text") partial(item.text);
        else {
          lastSettledSegment = item.segment;
          settled(item.text);
        }
      } else if (item.type === "error") fail(Error(item.error));
    } catch { fail(Error(ui("语音服务返回了无效数据，已识别文字仍保留在草稿中"))); }
  };
  const frames = speechFrames(threshold, pcm => send(pcm), () => send(JSON.stringify({ type:"end" })));
  try {
    await ready;
    stopMic = await microphone(signal, packet => { level(packet.level); frames.push(packet); },
      () => fail(Error(ui("麦克风已断开，转录已暂停"))));
    if (closed) { stopMic(); throw signal.reason || Error(ui("语音连接已断开")); }
    return {
      async finish() {
        if (!finishing && !closed) {
          finishing = true; stopMic(); level(0); frames.flush();
          finishTimeout = setTimeout(() => fail(Error(ui("最后一段转录未能及时完成，已识别文字保留在草稿中，可再次点击完成"))), 45000);
          send(JSON.stringify({ type:"finish" }));
        }
        await done;
      },
    };
  } catch (error) { close(error); throw error; }
}
