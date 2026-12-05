import { fault } from "../storage.mjs";

export async function complete(p, messages, max_tokens = 100, signal, { tools } = {}) {
  let r;
  const host = new URL(p.base).hostname;
  try {
    r = await fetch(p.base + "/chat/completions", {
      method: "POST",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + p.secret,
      },
      body: JSON.stringify({
        model: p.model,
        messages,
        max_tokens,
        ...(tools && { tools, tool_choice: "required", parallel_tool_calls: false }),
        ...(host === "api.deepseek.com"
          ? { thinking: { type: "disabled" }, ...(tools && {temperature:0}) }
          : {}),
      }),
    });
  } catch {
    signal?.throwIfAborted();
    fault("未能连接模型接口，请检查地址、网络及超时设置", 502);
  }
  if (!r.ok) {
    const hint = tools && [400, 422].includes(r.status)
      ? "，请确认模型接口支持必选工具调用" : "，请核对密钥、模型和余额";
    fault("模型接口返回 HTTP " + r.status + hint, 502);
  }
  const choice = (await r.json().catch(() => null))?.choices?.[0];
  const message = choice?.message;
  if (tools) {
    if (choice?.finish_reason === "length") fault("模型输出已截断，本次补全未应用", 502);
    if (choice?.finish_reason && !["tool_calls", "stop"].includes(choice.finish_reason))
      fault("模型未完成本次补全工具调用", 502);
    if (!Array.isArray(message?.tool_calls) || message.tool_calls.length !== 1)
      fault("模型未返回单个补全工具调用，请确认模型支持工具调用", 502);
    if (message.tool_calls[0]?.type !== "function" ||
        !tools.some(tool => tool.function.name === message.tool_calls[0]?.function?.name))
      fault("模型返回了当前补全不可用的工具", 502);
    return message.tool_calls;
  }
  if (typeof message?.content !== "string" || !message.content.trim())
    fault("模型没有返回可用文本", 502);
  return message.content;
}

export async function discoverModels({ base, secret }) {
  let response;
  try {
    response = await fetch(base + "/models", {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { authorization: "Bearer " + secret },
    });
  } catch {
    fault("无法获取模型列表，可以手动填写模型名称", 502);
  }
  if (!response.ok)
    fault(
      "模型列表接口返回 HTTP " + response.status + "，可以手动填写模型名称",
      502,
    );
  const payload = await response.json().catch(() => null);
  const names = Array.isArray(payload?.data)
    ? payload.data
        .map((m) => m?.id)
        .filter((m) => typeof m === "string" && m.length && m.length <= 200)
    : [];
  if (!names.length) fault("接口没有返回模型名称，可以手动填写", 502);
  return [...new Set(names)].sort();
}
