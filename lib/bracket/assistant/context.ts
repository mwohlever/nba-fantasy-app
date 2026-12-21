import { createHmac, timingSafeEqual } from "node:crypto";
import { assistantLimits } from "./config";
import type { AssistantQuestion } from "./tools";
import type { EvidenceFact, GameCondition } from "./evidence";

export type PlacementFocus = { metric: "first" | "top2" | "top3"; participant: string; teamId?: string };
export type ConversationTurn = { question: string; reply?: string; placement?: PlacementFocus; conversational?: boolean; snapshot?: string; hypothesis?: GameCondition; requiredOutcome?: GameCondition; evidence?: Pick<EvidenceFact, "kind" | "text">[]; calls: AssistantQuestion[]; focus?: { ref: string; gameId?: string }[] };
export type ConversationScope = { userId: string; groupId: string; contestId: string; privacy: string };
type Continuation = { scope: ConversationScope; expires: number; turns: ConversationTurn[] };

function signature(encoded: string, secret: string) {
  return createHmac("sha256", secret).update("ask-bracket-v1:" + encoded).digest("base64url");
}
export function readContinuation(token: string | undefined, scope: ConversationScope, secret: string, now = Date.now()): ConversationTurn[] {
  if (!token || token.length > 6000) return [];
  const [encoded, signed, extra] = token.split(".");
  if (!encoded || !signed || extra !== undefined) return [];
  const expected = Buffer.from(signature(encoded, secret)), actual = Buffer.from(signed);
  if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) return [];
  try {
    const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Continuation;
    if (value.expires < now || value.expires > now + assistantLimits.contextLifetimeMs ||
      JSON.stringify(value.scope) !== JSON.stringify(scope) || !Array.isArray(value.turns)) return [];
    return value.turns.slice(-2);
  } catch { return []; }
}
export function writeContinuation(turns: ConversationTurn[], scope: ConversationScope, secret: string, now = Date.now()) {
  const latest = turns.at(-1);
  // Several reactions in a row should not displace the last factual topic.
  // Retain at most two signed turns and preserve the existing size/expiry limits.
  const factual = latest?.conversational ? turns.slice(0, -1).findLast((turn) => !turn.conversational && turn.reply) : undefined;
  const retained = factual && latest ? [factual, latest] : turns.slice(-2);
  while (retained.length && JSON.stringify(retained).length > assistantLimits.maxContextChars) retained.shift();
  const encoded = Buffer.from(JSON.stringify({ scope, expires: now + assistantLimits.contextLifetimeMs, turns: retained })).toString("base64url");
  return encoded + "." + signature(encoded, secret);
}
