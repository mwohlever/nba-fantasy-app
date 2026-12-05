/** A stored final can already advance the bracket while its persisted scores are still being rebuilt. */
export function bracketScoringPending(status: string, winner: string | null, metadata?: Record<string, unknown> | null) {
  return status === "final" && Boolean(winner) && metadata?.bracket_scoring_synced_winner !== winner;
}
