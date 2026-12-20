export const assistantLimits = {
  maxCalls: 4, maxTools: 3, maxOutputTokens: 800, maxInputTokens: 7000,
  maxPayloadBytes: 18000, countTokenAllowance: 24000, maxQuestionChars: 600,
  timeoutMs: 25000, maxContextChars: 3500, contextLifetimeMs: 20 * 60 * 1000,
} as const;

// Microdollars per million tokens. Standard global API, short context, default 30-minute cache.
const models = {
  "gpt-6-luna": { input: 100000, cached: 10000, write: 125000, output: 500000 },
  "gpt-6.1-terra": { input: 1000000, cached: 50000, write: 1250000, output: 5000000 },
} as const;
export type AssistantModel = keyof typeof models;
export type AssistantEffort = "none" | "low";
export type AssistantServiceTier = "default" | "fast";
export function configuredServiceTier(value: unknown): AssistantServiceTier | null {
  return value === undefined || value === "default" ? "default" : value === "fast" ? "fast" : null;
}
const tierMultiplier = (tier: AssistantServiceTier) => tier === "fast" ? 2 : 1;
export function configuredEffort(value: unknown): AssistantEffort | null {
  return value === undefined || value === "none" ? "none" : value === "low" ? "low" : null;
}
export type TokenUsage = { input: number; output: number; cached: number; written: number; reasoning?: number };
const microCost = (tokens: number, rate: number) => Math.ceil(tokens * rate / 1000000);
export function configuredModel(value: string | undefined): AssistantModel | null {
  const model = value || "gpt-6-luna";
  return Object.hasOwn(models, model) ? model as AssistantModel : null;
}
export function maxReservation(model: AssistantModel, tier: AssistantServiceTier = "default") {
  const rate = models[model];
  return assistantLimits.maxCalls * (microCost(assistantLimits.maxInputTokens, rate.write * tierMultiplier(tier)) +
    microCost(assistantLimits.maxOutputTokens, rate.output * tierMultiplier(tier)) + microCost(assistantLimits.countTokenAllowance, rate.write * tierMultiplier(tier)));
}
export function modelUsageCost(model: AssistantModel, usage: TokenUsage, tier: AssistantServiceTier = "default") {
  const rate = models[model];
  return Math.ceil(((usage.input - usage.cached - usage.written) * rate.input + usage.cached * rate.cached +
    usage.written * rate.write + usage.output * rate.output) * tierMultiplier(tier) / 1000000);
}
export function countAllowanceCost(model: AssistantModel, tokens: number, tier: AssistantServiceTier = "default") {
  // Token-count endpoint billing is not specified in the public docs. Retain a
  // conservative input charge in the application ledger until live billing is verified.
  return microCost(tokens, models[model].write * tierMultiplier(tier));
}
export function assistantConfig(env: NodeJS.ProcessEnv) {
  const model = configuredModel(env.ASK_BRACKET_MODEL);
  const effort = configuredEffort(env.ASK_BRACKET_REASONING_EFFORT);
  const serviceTier = configuredServiceTier(env.ASK_BRACKET_SERVICE_TIER);
  function limit(name: string, fallback: number, max: number) {
    const value = env[name] === undefined ? fallback : Number(env[name]);
    return Number.isSafeInteger(value) && value > 0 && value <= max ? value : null;
  }
  const tournament = limit("ASK_BRACKET_TOURNAMENT_BUDGET_CENTS", 300, 300);
  const monthly = limit("ASK_BRACKET_MONTHLY_BUDGET_CENTS", 500, 500);
  const minute = limit("ASK_BRACKET_PER_MINUTE", 5, 5);
  const day = limit("ASK_BRACKET_PER_DAY", 20, 20);
  const questions = limit("ASK_BRACKET_TOURNAMENT_QUESTIONS", 1000, 1000);
  if (env.ASK_BRACKET_ENABLED !== "true" || !model || !effort || !serviceTier || !env.OPENAI_API_KEY || !env.ASK_BRACKET_CONTEXT_SECRET ||
    env.ASK_BRACKET_CONTEXT_SECRET.length < 32 || !tournament || !monthly || !minute || !day || !questions) return null;
  return { model, effort, serviceTier, apiKey: env.OPENAI_API_KEY, contextSecret: env.ASK_BRACKET_CONTEXT_SECRET,
    tournamentCap: tournament * 10000, monthlyCap: monthly * 10000, minute, day, questions, reserve: maxReservation(model, serviceTier) };
}
export type AssistantConfig = NonNullable<ReturnType<typeof assistantConfig>>;
