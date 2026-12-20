import "server-only";
import { assistantLimits, type AssistantModel, type AssistantServiceTier, type TokenUsage } from "./config";

export type ProviderInput = Record<string, unknown>;
export type ProviderOutput = { type: string; name?: unknown; arguments?: unknown; call_id?: unknown; content?: unknown };
export type ProviderResponse = { status: string; output: ProviderOutput[]; usage: TokenUsage; serviceTier?: AssistantServiceTier };
export type AssistantProvider = {
  count: (input: ProviderInput, signal: AbortSignal) => Promise<number>;
  respond: (input: ProviderInput, signal: AbortSignal) => Promise<ProviderResponse>;
};
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** Fixed API host, no automatic retries or SDK background behavior. */
export function openAiProvider(apiKey: string, model: AssistantModel, serviceTier: AssistantServiceTier = "default"): AssistantProvider {
  async function post(path: "responses/input_tokens" | "responses", body: ProviderInput, signal: AbortSignal) {
    const response = await fetch(`https://api.openai.com/v1/${path}`, {
      method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body), signal, cache: "no-store", redirect: "error",
    });
    if (!response.ok) throw new Error("AI provider unavailable");
    return response.json();
  }
  return {
    async count(input, signal) {
      const body = await post("responses/input_tokens", input, signal);
      if (!isCount(body.input_tokens)) throw new Error("Missing token count");
      return body.input_tokens;
    },
    async respond(input, signal) {
      const body = await post("responses", { ...input, model, store: false, max_output_tokens: assistantLimits.maxOutputTokens,
        service_tier: serviceTier }, signal);
      const actualTier = body.service_tier === "priority" || body.service_tier === "fast" ? "fast" :
        body.service_tier === "default" ? "default" : undefined;
      if (body.service_tier !== undefined && !actualTier || serviceTier === "default" && actualTier === "fast") {
        throw new Error("Unexpected AI service tier");
      }
      const usage = body.usage;
      if (!isCount(usage?.input_tokens) || !isCount(usage?.output_tokens)) throw new Error("Missing usage");
      const cached = usage.input_tokens_details?.cached_tokens;
      const written = usage.input_tokens_details?.cache_write_tokens;
      // Missing breakdown is charged at the maximum cache-write rate.
      const cachedTokens = isCount(cached) && isCount(written) ? cached : 0;
      const writtenTokens = isCount(cached) && isCount(written) ? written : usage.input_tokens;
      if (cachedTokens + writtenTokens > usage.input_tokens) throw new Error("Invalid usage");
      return { status: body.status, ...(actualTier ? { serviceTier: actualTier } : {}), output: Array.isArray(body.output) ? body.output : [],
        usage: { input: usage.input_tokens, output: usage.output_tokens, cached: cachedTokens, written: writtenTokens,
          ...(isCount(usage.output_tokens_details?.reasoning_tokens) && usage.output_tokens_details.reasoning_tokens <= usage.output_tokens ? { reasoning: usage.output_tokens_details.reasoning_tokens } : {}) } };
    },
  };
}
