import { testChatConnection, discoverModels } from "./client.mjs";
import { fillMiddle } from "./fim.mjs";
import {
  deleteProvider,
  legacyConnection,
  profiles,
  providerConnection,
  saveLegacy,
  saveProvider,
  selectModel,
} from "./providers.mjs";
import { fault } from "../storage.mjs";

export async function modelRoute(path, method, body) {
  if (path === "/api/models" && method === "GET") return profiles();
  if (method !== "POST") fault("无此接口", 404);
  const data = await body();
  switch (path) {
    case "/api/providers/save":
      return saveProvider(data);
    case "/api/providers/delete":
      return deleteProvider(data.id, data.kind);
    case "/api/providers/discover": {
      const config = providerConnection(data);
      // DeepSeek's /beta endpoint exposes FIM but not the model directory.
      if (data.kind === "fim" && config.base === "https://api.deepseek.com/beta")
        config.base = "https://api.deepseek.com";
      return { models: await discoverModels(config) };
    }
    case "/api/providers/test":
    case "/api/models/test": {
      const config =
        path === "/api/models/test"
          ? legacyConnection(data)
          : { ...providerConnection(data), model: data.model };
      if (typeof config.model !== "string" || !config.model.trim())
        fault("请选择要测试的模型");
      if (data.kind === "fim") {
        const result = await fillMiddle(config,{prompt:"function add(a, b) {\n  return ",suffix:";\n}",max_tokens:16});
        if (!result.text.trim()) fault("FIM 测试未返回补全内容",502);
      } else await testChatConnection(config);
      return { message: "测试成功 · " + config.model };
    }
    case "/api/models/save":
      return saveLegacy(data);
    case "/api/models/switch":
      return selectModel(data.id, data.scope);
    default:
      fault("无此接口", 404);
  }
}
