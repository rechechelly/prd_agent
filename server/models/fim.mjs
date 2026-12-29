import { fault } from "../storage.mjs";

// The browser owns the snapshot and preview. Only forward FIM fields, never a
// client-supplied URL, credential, tool schema, file ID or model name.
export async function fillMiddle(config, input, signal) {
  const { prompt, suffix = "", max_tokens = 96, temperature = 0.15, stop } = input ?? {};
  if (typeof prompt !== "string" || !prompt.length || typeof suffix !== "string" ||
      prompt.length + suffix.length > 48000 || !Number.isInteger(max_tokens) ||
      max_tokens < 1 || max_tokens > 4096 || !Number.isFinite(temperature) ||
      temperature < 0 || temperature > 2 ||
      (stop !== undefined && (!Array.isArray(stop) || !stop.length || stop.length > 16 ||
        stop.some(s => typeof s !== "string" || !s || Buffer.byteLength(s) > 512))))
    fault("FIM 补全参数无效");
  const timeout = AbortSignal.timeout(30000);
  let response, data;
  try {
    response = await fetch(config.base + "/completions", {
      method:"POST", redirect:"error", signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
      headers:{"content-type":"application/json", authorization:"Bearer " + config.secret},
      body:JSON.stringify({model:config.model,prompt,suffix,max_tokens,temperature,stop,stream:false}),
    });
    if (response.ok) data = await response.json();
    else await response.body?.cancel();
  } catch {
    signal?.throwIfAborted();
    fault(timeout.aborted ? "FIM 补全请求超时" : "FIM 接口连接失败或响应格式无效",502);
  }
  if (!response.ok) {
    if (response.status === 429) fault("FIM 接口请求过于频繁（HTTP 429），请稍后重试",502);
    if (response.status >= 500) fault("FIM 服务暂时不可用，请稍后重试",502);
    fault("FIM 接口返回 HTTP " + response.status + "，请检查 Base URL、密钥和模型 ID",502);
  }
  const choice = data?.choices?.[0];
  if (typeof choice?.text !== "string" || choice.text.length > 64000)
    fault("FIM 接口需要返回 choices[0].text",502);
  if (choice.finish_reason != null && !["stop","length"].includes(choice.finish_reason))
    fault("FIM 补全未正常结束",502);
  return {text:choice.text, truncated:choice.finish_reason === "length"};
}
