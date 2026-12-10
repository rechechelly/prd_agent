export function transcript(text, final = false) {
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
  form.set("model", config.model); form.set("file", wav(audio), "speech.wav"); form.set("stream", String(Boolean(update)));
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
      if (typeof delta === "string") { text += delta; update?.(transcript(text)); }
      if (item.type === "transcript.text.done" && typeof item.text === "string") {
        text = item.text; finished = true;
      }
    }
  }
  if (!finished) throw Error("语音连接提前结束，已识别的文字仍保留在草稿中");
  return transcript(text, true);
}
export async function transcribe(config, audio, language, signal, update) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
  try { return await transcriptionAPI(config, audio, language, deadline, update); }
  catch (error) {
    if (error.message === "fetch failed") throw Error("无法连接语音接口，请检查地址、密钥和网络");
    throw error;
  }
}
