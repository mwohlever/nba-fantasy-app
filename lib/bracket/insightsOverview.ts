import { analyzeUpcomingCompetitionScenarios, type CompetitionScenarios } from "./competitionScenarios";
import { deriveGameImplications, type ImplicationEntry } from "./gameImplications";
import type { ImplicationsResponse } from "./gameImplications.server";
import { implicationTeamName, pointLabel } from "./implicationCopy";
import { deriveBracketConsensus, deriveBracketIdentity } from "./insights";
import { rankBracketEntries } from "./ranking";
import { scoreBracket } from "./scoring";
import { orderedBracketGames, resolveBracketGame } from "./topology";
import type { BracketResults, BracketTopology } from "./types";

export type InsightsPerspective = "participant" | "competition";
export type InsightsGame = { gameId: string; scheduledAt: string | null; status: string };
type Entry = ImplicationEntry & { id: number };
type Standing = CompetitionScenarios["current"]["entries"][number];
type OverviewInput = {
  context: Pick<ImplicationsResponse, "poolState" | "contestLock" | "subjects" | "subject" | "teamNames">;
  perspective: InsightsPerspective;
  topology: BracketTopology;
  results: BracketResults;
  games: InsightsGame[];
  selected: ImplicationEntry | null;
  frozen: Entry[] | null;
  officialTotal: number | null;
};

function outlook(row?: Standing) {
  if (!row) return null;
  if (row.clinchedOutright) return "First place secured";
  if (row.eliminated) return "Out of first-place contention";
  if (row.clinchedShareOnPoints) return "At least a share of first on points";
  return row.onlyTieOnPoints ? "Can still tie for first on points" : "Still in contention for first";
}

// Call out a better outcome only when its finish bounds and first-place
// opportunities are no worse and at least one of them improves.
function improves(a: Standing, b: Standing) {
  return Number(a.canFinishFirst) >= Number(b.canFinishFirst) &&
    Number(a.canWinOutright) >= Number(b.canWinOutright) &&
    Number(a.clinchedShare) >= Number(b.clinchedShare) &&
    Number(a.clinchedOutright) >= Number(b.clinchedOutright) &&
    a.bestRank <= b.bestRank && a.worstRank <= b.worstRank &&
    (a.canFinishFirst !== b.canFinishFirst || a.canWinOutright !== b.canWinOutright ||
      a.clinchedShare !== b.clinchedShare || a.clinchedOutright !== b.clinchedOutright ||
      a.bestRank < b.bestRank || a.worstRank < b.worstRank);
}

function advantage(a: Standing, b: Standing) {
  if (a.clinchedOutright && !b.clinchedOutright) return "Clinches first place.";
  if (a.canFinishFirst && !b.canFinishFirst) return "Keeps a path to first open.";
  if (a.clinchedShare && !b.clinchedShare) return "Secures at least a share of first.";
  if (a.canWinOutright && !b.canWinOutright) return "Keeps an outright win possible.";
  if (a.bestRank < b.bestRank) return `Keeps a finish as high as #${a.bestRank} on points in play.`;
  return `Improves the worst possible finish on points to #${a.worstRank}.`;
}

export function buildInsightsOverview({ context, perspective, topology, results, games, selected, frozen, officialTotal }: OverviewInput) {
  const groupReady = context.contestLock.locked && context.poolState === "available";
  const cohort = groupReady && frozen ? [...frozen].sort((a, b) => a.id - b.id) : null;
  const byGame = new Map(games.map((game) => [game.gameId, game]));
  const ordered = orderedBracketGames(topology);
  const final = ordered.at(-1);
  const upcoming = ordered.flatMap((node) => {
    const game = byGame.get(node.id);
    if (!game || results[node.id] || game.status === "final") return [];
    const [a, b] = resolveBracketGame(topology, node.id, results).teamIds;
    return a && b ? [{ ...game, round: node.roundKey, teams: [a, b] as [string, string] }] : [];
  });
  const ids = upcoming.map((game) => game.gameId);
  const anchor = perspective === "participant" ? selected?.id : cohort?.[0]?.id;
  // A completed game can anchor the overall exact summary even when no matchup
  // is ready. Its branch is not used as an upcoming outcome.
  const scenarios = cohort && cohort.length > 1 && anchor != null && cohort.some((entry) => entry.id === anchor) && final
    ? analyzeUpcomingCompetitionScenarios({ topology, results, entries: cohort, subjectId: anchor, officialTotal }, ids.length ? ids : [final.id], !ids.length)
    : null;
  const overall = scenarios?.values().next().value?.current;
  const team = (id: string) => implicationTeamName(context.teamNames, id);
  const label = (id: number) => {
    const subject = context.subjects.find((row) => row.entryId === id);
    return subject && context.subjects.filter((row) => row.entrantId === subject.entrantId).length === 1
      ? subject.entrantName : subject?.label ?? cohort?.find((row) => row.id === id)?.label ?? "A bracket";
  };
  const selectedScore = selected ? scoreBracket(topology, selected.picks, results, selected.rules) : null;
  const currentScores = selected && selectedScore ? new Map([[selected, selectedScore]]) : undefined;
  const identity = selected ? deriveBracketIdentity({ topology, picks: selected.picks, officialGames: [] }) : null;
  const selectedStanding = overall?.entries.find((row) => row.entryId === selected?.id);
  const participant = selected && selectedScore && identity && perspective === "participant" ? {
    champion: identity.championPick ? team(identity.championPick) : null,
    finalists: identity.deepRoundPicks.filter((pick) => pick.roundOrder !== final?.roundOrder).map((pick) => team(pick.teamId)),
    pointsEarned: selectedScore.pointsEarned,
    maximumPossible: selectedScore.pointsEarned + selectedScore.pointsStillAvailable,
    remaining: selectedScore.pointsStillAvailable,
    outlook: outlook(selectedStanding),
    guide: upcoming.sort((a, b) => (a.scheduledAt ?? "9999").localeCompare(b.scheduledAt ?? "9999")).map((game) => {
      const analysis = deriveGameImplications({ topology, gameId: game.gameId, results, subject: selected, rivals: null,
        currentScores });
      const original = selected.picks[game.gameId] ?? null;
      const branches = scenarios?.get(game.gameId)?.comparison?.outcomes ?? [];
      const [left, right] = branches.map((branch) => branch.entries.find((row) => row.entryId === selected.id));
      const better = left && right ? improves(left, right) ? 0 : improves(right, left) ? 1 : -1 : -1;
      const preferred = better === 0 && left && right ? { team: team(branches[0].teamId), reason: advantage(left, right) }
        : better === 1 && left && right ? { team: team(branches[1].teamId), reason: advantage(right, left) } : null;
      return {
        ...game, teams: game.teams.map((id) => context.teamNames[id] ?? id),
        original: original ? team(original) : null,
        originalInMatchup: original !== null && game.teams.includes(original),
        interests: analysis.exposure.filter((row) => row.immediatePointsIfWinner > 0 || row.currentFuturePoints > 0)
          .map((row) => ({ team: team(row.teamId), immediate: row.immediatePointsIfWinner, downstream: row.currentFuturePoints })),
        preferred: preferred && team(branches[better].teamId) !== (original ? team(original) : null) ? preferred : null,
      };
    }),
  } : null;

  const competition = perspective === "competition" && cohort ? (() => {
    const consensus = deriveBracketConsensus(topology, cohort.map((entry) => ({
      id: entry.id, entrantId: "", lockedAt: null, picks: entry.picks, rulesSnapshot: entry.rulesSnapshot ?? null,
    })));
    const scores = new Map(cohort.map((entry) => [entry.id, scoreBracket(topology, entry.picks, results, entry.rules)]));
    const scored = cohort.map((entry) => ({ entry, score: scores.get(entry.id)! }));
    const currentLeaders = [...scored].sort((a, b) => b.score.pointsEarned - a.score.pointsEarned || a.entry.id - b.entry.id);
    const stories = upcoming.flatMap((game) => {
      const branches = scenarios?.get(game.gameId)?.comparison?.outcomes ?? [];
      return branches.flatMap((branch) => {
        const winner = team(branch.teamId);
        const clinches = branch.entries.filter((entry) => entry.newlyClinchedOutright);
        const eliminated = branch.entries.filter((entry) => entry.newlyEliminated);
        if (clinches.length) return [{ gameId: game.gameId, priority: 3, text: `A win by ${winner} would clinch first for ${label(clinches[0].entryId)}.` }];
        if (eliminated.length) return [{ gameId: game.gameId, priority: 2, text: `A win by ${winner} would end the first-place hopes of ${eliminated.slice(0, 2).map(({ entryId }) => label(entryId)).join(" and ")}${eliminated.length > 2 ? ` and ${eliminated.length - 2} more` : ""}.` }];
        const needs = branch.entries.find((entry) => entry.requiresThisWinner);
        return needs ? [{ gameId: game.gameId, priority: 1, text: `${label(needs.entryId)} needs ${winner} to win to stay in contention.` }] : [];
      });
    });
    if (final && upcoming.some((game) => game.gameId === final.id) &&
        (overall?.entries.filter((entry) => entry.clinchedShareOnPoints && entry.tiebreakerCanDecideFirst).length ?? 0) >= 2) {
      stories.push({ gameId: final.id, priority: 3, text: "The combined championship score could decide first place." });
    }
    for (const game of upcoming) {
      if (stories.some((story) => story.gameId === game.gameId)) continue;
      const split = consensus.games.find((row) => row.gameId === game.gameId);
      const lone = split?.teams.find((row) => row.unique && game.teams.includes(row.teamId));
      const other = split?.teams.find((row) => row.teamId !== lone?.teamId && row.count >= 2 && game.teams.includes(row.teamId));
      const entrant = lone && cohort.find((entry) => entry.picks[game.gameId] === lone.teamId);
      if (lone && other && entrant) {
        const immediate = scores.get(entrant.id)?.breakdown.find((row) => row.gameId === game.gameId)?.possiblePoints ?? 0;
        if (immediate) stories.push({ gameId: game.gameId, priority: 0,
          text: `${label(entrant.id)} is the only bracket on ${team(lone.teamId)}. A win would be worth ${pointLabel(immediate)} to that bracket.` });
      }
    }
    const status = overall?.entries ?? [];
    const first = currentLeaders[0];
    const second = currentLeaders.find(({ entry }) => first && entry.id !== first.entry.id);
    if (first && second && first.score.pointsEarned !== second.score.pointsEarned) {
      for (const game of upcoming) {
        if (stories.some((story) => story.gameId === game.gameId)) continue;
        const challenger = second.entry.picks[game.gameId];
        const leaderPick = first.entry.picks[game.gameId];
        const points = second.score.breakdown.find((row) => row.gameId === game.gameId)?.possiblePoints ?? 0;
        if (challenger && leaderPick && challenger !== leaderPick && game.teams.includes(challenger) && game.teams.includes(leaderPick) &&
            points > first.score.pointsEarned - second.score.pointsEarned) {
          stories.push({ gameId: game.gameId, priority: 1,
            text: `A win by ${team(challenger)} would put ${label(second.entry.id)} ahead of ${label(first.entry.id)} on points from this game alone.` });
        }
      }
    }
    const complete = ordered.every(({ id }) => Boolean(results[id]));
    const rankings = complete ? rankBracketEntries(scored, officialTotal,
      ({ entry, score }) => ({ points: score.pointsEarned, rules: entry.rulesSnapshot, frozenPrediction: entry.frozenPrediction }), (a, b) => a.entry.id - b.entry.id) : [];
    const leader = rankings[0];
    stories.sort((a, b) => b.priority - a.priority);
    return {
      total: cohort.length,
      stories: stories.filter((story, index) => stories.findIndex((other) => other.gameId === story.gameId) === index).slice(0, 5),
      champions: consensus.champion.map((row) => ({ team: team(row.teamId), count: row.count,
        status: final && results[final.id] === row.teamId ? "Won" : final && scored.every(({ entry, score }) => entry.picks[final.id] !== row.teamId ||
            ["eliminated", "incorrect"].includes(score.breakdown.find((pick) => pick.gameId === final.id)?.status ?? "")) ? "Out" : null })),
      contenders: status.filter((entry) => !entry.eliminated && !entry.clinchedOutright).length,
      eliminated: status.filter((entry) => entry.eliminated).length,
      clinched: status.filter((entry) => entry.clinchedOutright).map((entry) => label(entry.entryId)),
      paths: status.filter((entry) => !entry.eliminated && !entry.clinchedShare && entry.exampleFirstOnPoints)
        .map((entry) => ({ label: label(entry.entryId), winners: Object.entries(entry.exampleFirstOnPoints ?? {})
          .filter(([id]) => !results[id]).flatMap(([, winner]) => winner ? [team(winner)] : []) }))
        .filter((path) => path.winners.length > 0 && path.winners.length <= 3).slice(0, 3),
      final: leader ? { leaders: rankings.filter((row) => row.rank === 1).map(({ row }) => label(row.entry.id)),
        points: leader.row.score.pointsEarned, awaitingScore: officialTotal == null && status.some((entry) => entry.tiebreakerCanDecideFirst) } : null,
    };
  })() : null;

  return { participant, competition };
}

export type InsightsOverview = ReturnType<typeof buildInsightsOverview>;
export type InsightsResponse = Pick<ImplicationsResponse, "contestId" | "groupId" | "subjects" | "subject" | "poolState" | "readiness" | "contestLock"> & InsightsOverview;
