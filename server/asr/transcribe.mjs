import WebSocket from "ws";
import { fault } from "../storage.mjs";

export function speechAudio(input) {
  if (!['auto', 'zh', 'en', 'ja'].includes(input.language)) fault("不支持的转录语言");
  if (typeof input.audio !== "string" || input.audio.length > 700000 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(input.audio)) fault("音频数据无效或过长");
  const audio = Buffer.from(input.audio, "base64");
  if (!audio.length || audio.length % 2 || audio.length > 480000) fault("请提供不超过 15 秒的 16kHz 单声道 PCM16 音频");
  return audio;
}
function transcript(text, final = false) {
  const clean = text.replace(/(^|\n)language [^\n<]+<asr_text>/g, "$1");
  return final ? clean : clean.replace(/(^|\n)language[^\n]*$/, "$1");
}
function wav(audio) {
  const header = Buffer.alloc(44);
  header.write("RIFF"); header.writeUInt32LE(audio.length + 36, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write("data", 36);
  header.writeUInt32LE(audio.length, 40);
  return new Blob([header, audio], { type: "audio/wav" });
}
async function transcriptionAPI(config, audio, language, signal, update) {
  const url = new URL(config.endpoint);
  url.protocol = url.protocol === "ws:" ? "http:" : url.protocol === "wss:" ? "https:" : url.protocol;
  url.pathname = url.pathname.replace(/\/realtime$/, "/audio/transcriptions");
  const form = new FormData();
  form.set("model", config.model); form.set("file", wav(audio), "speech.wav"); form.set("stream", "true");
  if (language !== "auto") form.set("language", language);
  const response = await fetch(url, { method: "POST", body: form, signal, redirect: "error",
    headers: { Authorization: "Bearer " + config.secret } });
  if (!response.ok) throw Error("语音接口返回 HTTP " + response.status + "，请检查接口、密钥和模型");
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    const data = await response.json();
    if (typeof data.text !== "string") throw Error("语音接口未返回转录文本");
    return transcript(data.text, true);
  }
  let buffer = "", text = "", finished = false;
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") { finished = true; continue; }
      const item = JSON.parse(payload);
      if (item.error || item.type === "error") throw Error("语音接口未能完成转录");
      if (item.choices?.[0]?.finish_reason) finished = true;
      const delta = item.choices?.[0]?.delta?.content ?? item.delta;
      if (typeof delta === "string") { text += delta; update(transcript(text)); }
      if (item.type === "transcript.text.done" && typeof item.text === "string") {
        text = item.text; finished = true;
      }
    }
  }
  if (!finished) throw Error("语音连接提前结束，已识别的文字仍保留在草稿中");
  return transcript(text, true);
}
function realtimeAPI(config, audio, signal, update) {
  return new Promise((resolve, reject) => {
    const url = new URL(config.endpoint);
    url.protocol = url.protocol === "http:" ? "ws:" : url.protocol === "https:" ? "wss:" : url.protocol;
    url.searchParams.set("model", config.model);
    const socket = new WebSocket(url, { headers: { Authorization: "Bearer " + config.secret },
      handshakeTimeout: 15000, maxPayload: 2 * 1024 * 1024, followRedirects: false });
    let text = "", settled = false, started = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true; signal.removeEventListener("abort", abort);
      socket.terminate();
      error ? reject(error) : resolve(result);
    };
    const abort = () => finish(signal.reason || Error("转录已停止"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return abort();
    socket.on("message", bytes => {
      try {
        const item = JSON.parse(bytes.toString());
        if (item.type === "session.created" && !started) {
          started = true;
          socket.send(JSON.stringify({ type: "session.update", model: config.model }));
          socket.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
          for (let offset = 0; offset < audio.length; offset += 8000)
            socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio: audio.subarray(offset, offset + 8000).toString("base64") }));
          socket.send(JSON.stringify({ type: "input_audio_buffer.commit", final: true }));
        } else if (item.type === "transcription.delta" && typeof item.delta === "string") {
          text += item.delta; update(transcript(text));
        } else if (item.type === "transcription.done") {
          finish(null, transcript(typeof item.text === "string" ? item.text : text, true));
        } else if (item.type === "error") finish(Error("实时转录失败，请检查语音模型配置"));
      } catch { finish(Error("实时语音接口返回了无效数据")); }
    });
    socket.on("error", () => finish(Error("无法连接实时语音接口，请检查地址、密钥和网络")));
    socket.on("close", () => finish(Error("实时语音连接提前断开，已识别的文字仍保留在草稿中")));
  });
}
export async function transcribe(config, audio, language, signal, update) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
  return language === "auto" && new URL(config.endpoint).pathname.endsWith("/realtime")
    ? realtimeAPI(config, audio, deadline, update)
    : transcriptionAPI(config, audio, language, deadline, update);
}
