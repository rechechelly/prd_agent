import { speechProviders, saveSpeechProvider, removeSpeechProvider, speechConfig } from "./providers.mjs";
import { speechAudio, transcribe } from "./transcribe.mjs";
import { fault } from "../storage.mjs";
import { send } from "../http-response.mjs";

export async function speechRoute(path, req, res, body) {
  if (path === "/api/asr/providers" && req.method === "GET") return send(res, speechProviders());
  if (req.method !== "POST") fault("无此接口", 404);
  const input = await body();
  if (path === "/api/asr/providers/save") return send(res, saveSpeechProvider(input));
  if (path === "/api/asr/providers/delete") return send(res, removeSpeechProvider(input.id));
  if (path !== "/api/asr/transcribe") fault("无此接口", 404);
  const config = speechConfig(input), audio = speechAudio(input);
  const controller = new AbortController();
  res.on("close", () => controller.abort());
  res.writeHead(200, { "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no" });
  const emit = data => { if (!res.destroyed) res.write(JSON.stringify(data) + "\n"); };
  const heartbeat = setInterval(() => emit({ type: "ping" }), 10000);
  try {
    const text = await transcribe(config, audio, input.language, controller.signal,
      text => emit({ type: "text", text }));
    emit({ type: "done", text });
  } catch (error) {
    if (!controller.signal.aborted) emit({ type: "error", error: error.name === "TimeoutError" ? "语音转录超时，已识别的文字仍保留在草稿中" : error.message });
  } finally {
    clearInterval(heartbeat); res.end();
  }
}
