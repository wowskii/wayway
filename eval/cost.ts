// Cost of an approach, measured the same way for every approach: every LLM API call goes through fetch, so a
// wrapper adds each response's usage (tokens, and the US$ cost OpenRouter returns in usage.cost) to a meter.
// eval/run-ai.ts records the difference per decision. A guard stops a run that makes too many calls.
export type Usage = { calls: number; inputTokens: number; outputTokens: number; costUsd: number; callsWithoutCost: number };

const LLM_HOSTS = /openrouter\.ai|api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com/;
export const meter: Usage = { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, callsWithoutCost: 0 };
let limit = Infinity;
/** True once the run went past its call limit (the AI module wraps fetch errors, so callers check this too). */
export const overLimit = () => meter.calls > limit;

/** Adds one API response body (OpenAI/OpenRouter or Anthropic format) to a usage total. */
export function addUsage(total: Usage, body: unknown) {
  const u = ((body ?? {}) as { usage?: Record<string, unknown> }).usage ?? {};
  total.inputTokens += Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0;
  total.outputTokens += Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0;
  if (typeof u.cost === "number") total.costUsd += u.cost;
  else total.callsWithoutCost++;
}

export function installMeter(maxCalls: number) {
  limit = maxCalls;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!LLM_HOSTS.test(url)) return realFetch(input, init);
    if (++meter.calls > maxCalls) throw new Error(`Cost guard: more than ${maxCalls} LLM calls in this run (raise it with --max-calls).`);
    const res = await realFetch(input, init);
    try { addUsage(meter, await res.clone().json()); } catch { meter.callsWithoutCost++; }   // not JSON (a stream)
    return res;
  }) as typeof fetch;
}

/** Usage since `start` (a copy of the meter), plus the seconds since t0. */
export function since(start: Usage, t0: number) {
  return { calls: meter.calls - start.calls, inputTokens: meter.inputTokens - start.inputTokens,
    outputTokens: meter.outputTokens - start.outputTokens, costUsd: meter.costUsd - start.costUsd,
    callsWithoutCost: meter.callsWithoutCost - start.callsWithoutCost, seconds: (Date.now() - t0) / 1000 };
}
