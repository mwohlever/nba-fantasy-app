import "server-only";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import type { AssistantConfig } from "./config";
import type { TurnUsage } from "./conversation";

export async function reserveAssistantBudget(requestId: string, userId: string, contestId: string, config: AssistantConfig) {
  try {
    const result = await supabaseAdmin.rpc("reserve_bracket_assistant_usage", {
      p_request_id: requestId, p_user_id: userId, p_contest_id: contestId, p_model: config.model,
      p_reserve_micros: config.reserve, p_tournament_cap: config.tournamentCap, p_monthly_cap: config.monthlyCap,
      p_minute_limit: config.minute, p_day_limit: config.day, p_tournament_limit: config.questions,
    });
    if (result.error || !result.data || typeof result.data.status !== "string") return { status: "unavailable" } as const;
    return result.data as { status: string; lease_until?: string };
  } catch { return { status: "unavailable" } as const; }
}

export async function settleAssistantBudget(requestId: string, userId: string, usage: TurnUsage, completed: boolean) {
  try {
    const result = await supabaseAdmin.rpc("settle_bracket_assistant_usage", {
      p_request_id: requestId, p_user_id: userId, p_charged_micros: usage.charged, p_reported_micros: usage.reported,
      p_input_tokens: usage.inputTokens, p_output_tokens: usage.outputTokens, p_count_tokens: usage.countTokens,
      p_model_calls: usage.calls, p_outcome: usage.uncertain ? "uncertain" : completed ? "completed" : "failed",
    });
    return !result.error && result.data === true;
  } catch { return false; }
}
