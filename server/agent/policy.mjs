import { DEFAULT_COMPACTION_POLICY, defineTask } from "@earendil-works/pi-durable";
import { isDeepStrictEqual } from "node:util";
import { DEFAULT_CONTEXT_WINDOW } from "../../shared/chat-sessions.mjs";
export const loopPolicy = {
  maxTurns: null,
  maxCorrections: 2,
  maxProseContinuations: 3,
  maxStalledContinuations: 2,
  maxIdenticalFailedRounds: 3,
  settings: {
    toolExecution: "sequential",
    stream: { timeoutMs: 120000 },
    retry: { enabled: true },
  },
};

// Keep Pi's default budgets at 200k and above. At 32k its fixed background
// margin alone would exceed the entire window and its recent tail would be 20k.
export function compactionSettings(contextWindow = DEFAULT_CONTEXT_WINDOW) {
  const scale = Math.min(1, contextWindow / DEFAULT_CONTEXT_WINDOW);
  const { reserveTokens, keepRecentTokens, backgroundTokens } = DEFAULT_COMPACTION_POLICY;
  return {
    enabled: true,
    reserveTokens: Math.max(4096, Math.floor(reserveTokens * scale)),
    keepRecentTokens: Math.floor(keepRecentTokens * scale),
    backgroundTokens: Math.floor(backgroundTokens * scale),
  };
}
// Existing durable conversations may already have this registered task pending.
export const EndToolRound = defineTask({
  name: "xuye.compaction-boundary",
  version: 1,
  initial: () => ({ phase: "finish" }),
  phases: {
    finish: (_task, runtime, context) =>
      runtime.commit(
        () => ({
          status: "terminal",
          outcome: { status: "completed", result: { terminate: true } },
        }),
        context,
      ),
  },
  abort: (_task, runtime, context) =>
    runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context,
    ),
});

export function repeatedToolFailures() {
  let previous, count = 0;
  return (calls, results) => {
    if (!calls.length || results.length !== calls.length ||
        !results.every((result, i) => result.status === "failed" && result.name === calls[i].name)) {
      previous = undefined;
      count = 0;
      return;
    }
    const round = calls.map(({ name, arguments: args }, i) =>
      ({ name, args, error: results[i].error }));
    count = isDeepStrictEqual(round, previous) ? count + 1 : 1;
    previous = round;
    if (count >= loopPolicy.maxIdenticalFailedRounds)
      return `连续 ${count} 轮以相同参数调用 ${calls.map(c => c.name).join("、")} 均失败，本次任务已停止。${results[0].error || ""}`;
  };
}
