import { microphone, speechSegments } from "./audio";

function base64(pcm) {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
async function recognize(pcm, config, signal, update) {
  const response = await fetch("./api/asr/transcribe", { method: "POST", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...config, audio: base64(pcm) }) });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Error(error.error || "语音转录请求失败（HTTP " + response.status + "）");
  }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw Error("转录连接已断开，已识别的文字仍保留");
    buffer += decoder.decode(value, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      const item = JSON.parse(line);
      if (item.type === "error") throw Error(item.error);
      if (item.type === "text") update(item.text);
      if (item.type === "done") { update(item.text); await reader.cancel(); return; }
    }
  }
}
export async function startRecognition({ config, threshold, level, partial, settled, failed, signal }) {
  const queue = [], requests = new AbortController();
  let running, stopped = false;
  const abort = () => { stopped = true; queue.length = 0; requests.abort(); };
  signal.addEventListener("abort", abort, { once: true });
  async function drain() {
    if (running || stopped) return;
    running = (async () => {
      try {
        while (queue.length && !stopped) {
          await recognize(queue.shift(), config, requests.signal, partial);
          if (!stopped) settled();
        }
      } catch (error) { if (!stopped) failed(error); }
      finally { running = undefined; }
    })();
    await running;
  }
  const segments = speechSegments(threshold, pcm => {
    if (stopped) return;
    if (queue.reduce((n, item) => n + item.length, 0) + pcm.length > 480000) {
      failed(Error("转录速度暂时跟不上录音，已暂停收音，请稍后继续")); return;
    }
    queue.push(pcm); void drain();
  });
  try {
    const stopMic = await microphone(signal, packet => { level(packet.level); segments.push(packet); },
      () => failed(Error("麦克风已断开，转录已暂停")));
    return {
      async finish() {
        stopMic(); level(0); segments.flush();
        await drain();
        while (running) await running;
        signal.removeEventListener("abort", abort);
      },
    };
  } catch (error) {
    signal.removeEventListener("abort", abort); abort(); throw error;
  }
}
