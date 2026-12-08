import { randomUUID } from "node:crypto";
import { db, fault, seal, unseal, transaction, setting, set } from "../storage.mjs";

db.exec(`CREATE TABLE IF NOT EXISTS asr_providers(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, endpoint TEXT NOT NULL, secret TEXT NOT NULL, models TEXT NOT NULL
)`);

export function speechEndpoint(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { fault("请输入有效的语音接口地址"); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      !["https:", "wss:", ...(local ? ["http:", "ws:"] : [])].includes(url.protocol))
    fault("请使用 HTTPS 或 WSS 接口，地址中不能包含密钥");
  const path = url.pathname.replace(/\/+$/, "");
  if (!/\/(realtime|audio\/transcriptions)$/.test(path))
    fault("请填写以 /realtime 或 /audio/transcriptions 结尾的完整接口地址");
  if (path.endsWith("/audio/transcriptions") && url.protocol.startsWith("ws"))
    fault("音频转录接口请使用 HTTPS 地址");
  url.pathname = path;
  return url.href;
}
export function speechProviders() {
  const providers = db.prepare("SELECT id,name,endpoint,models FROM asr_providers ORDER BY name,rowid")
    .all().map(row => ({ ...row, models: JSON.parse(row.models), hasKey: true }));
  const stored = setting("asrSelection");
  let selection;
  try { selection = JSON.parse(stored); } catch {}
  const provider = providers.find(p => p.id === selection?.providerId) || providers[0];
  selection = provider ? { providerId: provider.id,
    model: provider.models.includes(selection?.model) ? selection.model : provider.models[0] } : null;
  const value = JSON.stringify(selection);
  if (stored !== value) set("asrSelection", value);
  return { providers, selection };
}
export function selectSpeechModel(input) {
  const { providerId, model } = input || {};
  speechConfig({ providerId, model });
  set("asrSelection", JSON.stringify({ providerId, model }));
  return speechProviders();
}
export function saveSpeechProvider(input) {
  const id = input.id || randomUUID(), name = String(input.name || "").trim();
  if (typeof id !== "string" || !id || id.length > 200 || !name || name.length > 100)
    fault("供应商名称或编号无效");
  const endpoint = speechEndpoint(input.endpoint);
  if (!Array.isArray(input.models) || !input.models.length || input.models.length > 100)
    fault("请填写 1 至 100 个语音模型名称");
  const models = [...new Set(input.models.map(v => typeof v === "string" ? v.trim() : ""))];
  if (models.some(v => !v || v.length > 200 || /[\r\n]/.test(v))) fault("语音模型名称无效");
  const prior = db.prepare("SELECT * FROM asr_providers WHERE id=?").get(id);
  const secret = String(input.apiKey || "").trim() || (prior?.endpoint === endpoint && unseal(prior.secret));
  if (!secret || secret.length > 8192 || /[\r\n]/.test(secret)) fault("请为此接口填写有效的 API Key");
  return transaction(() => {
    db.prepare(`INSERT INTO asr_providers VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      name=excluded.name,endpoint=excluded.endpoint,secret=excluded.secret,models=excluded.models`)
      .run(id, name, endpoint, seal(secret), JSON.stringify(models));
    return { ...speechProviders(), savedProviderId: id };
  });
}
export function removeSpeechProvider(id) {
  if (typeof id !== "string") fault("供应商编号无效");
  return transaction(() => {
    if (!db.prepare("DELETE FROM asr_providers WHERE id=?").run(id).changes) fault("语音供应商不存在", 404);
    return speechProviders();
  });
}
export function speechConfig({ providerId, model }) {
  if (typeof providerId !== "string" || typeof model !== "string") fault("请选择语音模型");
  const row = db.prepare("SELECT * FROM asr_providers WHERE id=?").get(providerId);
  if (!row || !JSON.parse(row.models).includes(model)) fault("语音模型已移除，请重新选择", 409);
  return { endpoint: row.endpoint, secret: unseal(row.secret), model };
}
