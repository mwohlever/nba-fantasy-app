import { pointLabel } from "./implicationCopy";
import { scoreBracket } from "./scoring";
import type { ScenarioEntry } from "./competitionScenarios";
import type { BracketResults, BracketTopology } from "./types";

export type EliminationEvidence = {
  rivalId: number | null;
  permanentLead: number | null;
  differingPointsLost: number;
  minimumPointsBehindFirst: number;
};

type Standing = {
  entryId: number;
  eliminated: boolean;
  onlyTieOnPoints: boolean;
  canWinOutright: boolean;
  tiebreakerCanDecideFirst: boolean;
  eliminationEvidence?: EliminationEvidence | null;
  guaranteedAhead?: number[] | null;
  minimumPointsBehindFirst: number;
};

export function eliminationEvidence(
  topology: BracketTopology,
  entries: ScenarioEntry[],
  results: BracketResults | null,
  row: { entryId: number; guaranteedAhead: number[] | null; minimumPointsBehindFirst: number },
): EliminationEvidence {
  const rivalId = row.guaranteedAhead?.[0] ?? null;
  const evidence = { rivalId, permanentLead: null as number | null, differingPointsLost: 0, minimumPointsBehindFirst: row.minimumPointsBehindFirst };
  const entrant = entries.find((entry) => entry.id === row.entryId);
  const rival = entries.find((entry) => entry.id === rivalId);
  if (!entrant || !rival || !results) return evidence;
  const a = scoreBracket(topology, entrant.picks, results, entrant.rules);
  const b = scoreBracket(topology, rival.picks, results, rival.rules);
  const lead = b.pointsEarned - a.pointsEarned;
  const rightByGame = new Map(b.breakdown.map((pick) => [pick.gameId, pick]));
  const sameRemaining = a.breakdown.every((left) => {
    const right = rightByGame.get(left.gameId);
    if (left.status !== "pending" && right?.status !== "pending") return true;
    return entrant.picks[left.gameId] === rival.picks[left.gameId] && entrant.rules[left.roundKey] === rival.rules[left.roundKey];
  });
  if (lead > 0 && sameRemaining) evidence.permanentLead = lead;
  evidence.differingPointsLost = a.breakdown.filter((pick) =>
    (pick.status === "incorrect" || pick.status === "eliminated") && entrant.picks[pick.gameId] && entrant.picks[pick.gameId] !== rival.picks[pick.gameId])
    .reduce((sum, pick) => sum + pick.possiblePoints, 0);
  return evidence;
}

/** Presentation only: a points tie must still admit a sole winner after the
 * championship tiebreaker to warrant this label. */
export function canWinViaTiebreaker(row: Pick<Standing, "eliminated" | "onlyTieOnPoints" | "canWinOutright" | "tiebreakerCanDecideFirst"> | undefined) {
  return Boolean(row && !row.eliminated && row.onlyTieOnPoints && row.canWinOutright && row.tiebreakerCanDecideFirst);
}

/** The same proof and tiebreaker wording serves every competition surface. */
export function competitionStandingReason(row: Standing | undefined, label: (id: number) => string, conditional = false): string | null {
  if (!row) return null;
  if (!row.eliminated) {
    if (canWinViaTiebreaker(row)) return "Cannot finish alone in 1st on bracket points, but can still win through the championship tiebreaker.";
    if (row.onlyTieOnPoints && !row.canWinOutright) return "First place can only be shared after tiebreakers are applied.";
    return null;
  }
  const evidence = row.eliminationEvidence;
  const rivalId = evidence?.rivalId ?? row.guaranteedAhead?.[0] ?? null;
  if (rivalId !== null) {
    const rival = label(rivalId);
    if (evidence?.permanentLead) {
      const verb = conditional ? "would have" : /^you$/i.test(rival) ? "have" : "has";
      return `${rival} ${verb} a ${evidence.permanentLead}-point lead with all remaining scoring picks matching.`;
    }
    const proof = `${rival} would finish ahead in every remaining outcome.`;
    return evidence?.differingPointsLost ? `${proof} ${pointLabel(evidence.differingPointsLost)} from differing picks ${conditional ? "would be" : "are"} gone.` : proof;
  }
  if (row.minimumPointsBehindFirst > 0) return `Even the best remaining outcome leaves this bracket ${pointLabel(row.minimumPointsBehindFirst)} behind first.`;
  return "Every remaining points tie favors another prediction.";
}


export function necessaryWinnerReason(winners: Record<string, string> | null | undefined, team: (id: string) => string, excludeGameId?: string) {
  const names = [...new Set(Object.entries(winners ?? {}).filter(([gameId]) => gameId !== excludeGameId).map(([, id]) => team(id)))];
  return names.length ? `Needs ${names.join(" and ")} to win to stay in contention.` : null;
}
