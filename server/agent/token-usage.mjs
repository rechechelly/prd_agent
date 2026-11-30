import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import { calculateContextTokens, estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";

export function addTokenUsage(left, right) {
  return {
    total: (left?.total || 0) + right.total,
    output: (left?.output || 0) + right.output,
    estimated: !!(left?.estimated || right.estimated),
  };
}

export function reportedTokenUsage(usage) {
  const total = usage && calculateContextTokens(usage);
  if (total > 0) return { total, output: usage.output || 0, estimated: false };
}

// A meter belongs to one user request, including its model calls after tools or compaction.
export function requestTokenMeter(progress, initial) {
  let completed = initial;
  const active = new Set();
  function snapshot() {
    let usage = completed;
    for (const call of active) usage = addTokenUsage(usage, call);
    return usage;
  }
  function observe(model, context, options, streamSimple) {
    const input = estimateContextTokens(context).tokens;
    const call = { total: input, output: 0, estimated: true };
    let characters = 0, lastUpdate = 0, timer;
    function publish() {
      timer = undefined;
      lastUpdate = Date.now();
      progress({ label: "模型正在输出", tokenUsage: snapshot() });
    }
    function onEvent(event) {
      if (["text_delta", "thinking_delta", "toolcall_delta"].includes(event.type) && event.delta) {
        // Pi estimates text at 3.5 characters per token. Count fragments without buffering their contents.
        characters += event.delta.length;
        active.add(call);
        call.output = Math.ceil(characters / 3.5);
        call.total = input + call.output;
        if (progress && !timer) {
          const delay = lastUpdate + 250 - Date.now();
          if (delay <= 0) publish();
          else timer = setTimeout(publish, delay);
        }
      } else if (event.type === "done" || event.type === "error") {
        clearTimeout(timer);
        active.delete(call);
        const message = event.message ?? event.error;
        const usage = reportedTokenUsage(message.usage) ?? (characters ? call : undefined);
        if (usage) {
          completed = addTokenUsage(completed, usage);
          progress?.({ tokenUsage: snapshot() });
        }
      }
    }
    return lazyStream(model, async () => streamSimple(model, context, options), { onEvent }, options?.signal);
  }
  return { snapshot, wrap: api => ({
    ...api,
    streamSimple: (model, context, options) => observe(model, context, options, api.streamSimple),
  }) };
}
