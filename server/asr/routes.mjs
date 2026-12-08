import { speechProviders, saveSpeechProvider, removeSpeechProvider, selectSpeechModel } from "./providers.mjs";
import { fault } from "../storage.mjs";
import { send } from "../http-response.mjs";

export async function speechRoute(path, req, res, body) {
  if (path === "/api/asr/providers" && req.method === "GET") return send(res, speechProviders());
  if (req.method !== "POST") fault("无此接口", 404);
  const input = await body();
  if (path === "/api/asr/providers/save") return send(res, saveSpeechProvider(input));
  if (path === "/api/asr/providers/delete") return send(res, removeSpeechProvider(input.id));
  if (path === "/api/asr/select") return send(res, selectSpeechModel(input));
  fault("无此接口", 404);
}
