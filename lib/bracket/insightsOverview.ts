import { analyzeUpcomingCompetitionScenarios, type CompetitionScenarios } from "./competitionScenarios";
import { deriveGameImplications, type ImplicationEntry } from "./gameImplications";
import type { ImplicationsResponse } from "./gameImplications.server";
import { implicationTeamName, pointLabel, possiblePoints } from "./implicationCopy";
import { bracketChampionshipSummary, selectInsightsStories, tournamentPickStories, type InsightsStory } from "./insightsStories";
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
  const eliminationReason = (row: Standing, conditionalResults = results) => {
    if (row.guaranteedAhead?.length) {
      const rival = cohort?.find((entry) => entry.id === row.guaranteedAhead![0]);
      const eliminated = cohort?.find((entry) => entry.id === row.entryId);
      if (rival && eliminated) {
        const a = scoreBracket(topology, eliminated.picks, conditionalResults, eliminated.rules);
        const b = scoreBracket(topology, rival.picks, conditionalResults, rival.rules);
        const lead = b.pointsEarned - a.pointsEarned;
        const sameRemaining = ordered.every((game, index) => {
          const left = a.breakdown[index], right = b.breakdown[index];
          if (left?.status !== "pending" && right?.status !== "pending") return true;
          return eliminated.picks[game.id] === rival.picks[game.id] && eliminated.rules[game.roundKey] === rival.rules[game.roundKey];
        });
        if (lead > 0 && sameRemaining) return `${label(rival.id)} ${conditionalResults === results ? "has" : "would have"} a ${lead}-point lead with all remaining scoring picks matching.`;
        const lost = a.breakdown.filter((pick) => (pick.status === "incorrect" || pick.status === "eliminated") &&
          eliminated.picks[pick.gameId] && eliminated.picks[pick.gameId] !== rival.picks[pick.gameId]);
        const lostPoints = lost.reduce((sum, pick) => sum + pick.possiblePoints, 0);
        if (lostPoints > 0) return `${label(rival.id)} would finish ahead in every outcome. ${pointLabel(lostPoints)} from differing picks ${conditionalResults === results ? "are" : "would be"} gone.`;
      }
      return `${label(row.guaranteedAhead[0])} would finish ahead in every remaining outcome.`;
    }
    if (row.minimumPointsBehindFirst > 0) return `Even the best remaining outcome leaves this bracket ${pointLabel(row.minimumPointsBehindFirst)} behind first.`;
    return "Every remaining points tie favors another prediction.";
  };
  const selectedScore = selected ? scoreBracket(topology, selected.picks, results, selected.rules) : null;
  const currentScores = selected && selectedScore ? new Map([
    [selected, selectedScore] as const,
    ...(cohort ?? []).filter((entry) => entry.id !== selected.id).map((entry) => [entry, scoreBracket(topology, entry.picks, results, entry.rules)] as const),
  ]) : undefined;
  const identity = selected ? deriveBracketIdentity({ topology, picks: selected.picks, officialGames: [] }) : null;
  const selectedStanding = overall?.entries.find((row) => row.entryId === selected?.id);
  const participant = selected && selectedScore && identity && perspective === "participant" ? {
    champion: identity.championPick ? team(identity.championPick) : null,
    finalists: identity.deepRoundPicks.filter((pick) => pick.roundOrder !== final?.roundOrder).map((pick) => team(pick.teamId)),
    pointsEarned: selectedScore.pointsEarned,
    maximumPossible: selectedScore.pointsEarned + selectedScore.pointsStillAvailable,
    remaining: selectedScore.pointsStillAvailable,
    outlook: outlook(selectedStanding),
    guide: upcoming.flatMap((game) => {
      const analysis = deriveGameImplications({ topology, gameId: game.gameId, results, subject: selected, rivals: cohort, currentScores });
      const original = selected.picks[game.gameId] ?? null;
      const interests = analysis.exposure.filter((row) => row.immediatePointsIfWinner > 0 || row.currentFuturePoints > 0)
        .map((row) => ({ team: team(row.teamId), immediate: row.immediatePointsIfWinner, downstream: row.currentFuturePoints }));
      const deep = analysis.exposure.some((row) => row.currentFuturePoints > 0 &&
        (row.futurePicks.length >= 2 || row.futurePicks.some((pick) =>
          ordered.some((node) => node.id === pick.gameId && node.roundOrder >= (final?.roundOrder ?? Infinity) - 1))));
      const branches = scenarios?.get(game.gameId)?.comparison?.outcomes ?? [];
      const [left, right] = branches.map((branch) => branch.entries.find((row) => row.entryId === selected.id));
      let preferred: { team: string; reason: string } | null = null;
      let priority = deep ? 2 : 0;
      let groupNote: string | null = null;
      // Small late changes to rank bounds can matter once bracket points are on
      // the board. Early recommendations need a first-place change or a real pick stake.
      if (left && right) {
        const [better, worse, winner] = improves(left, right) ? [left, right, branches[0].teamId] as const
          : improves(right, left) ? [right, left, branches[1].teamId] as const : [null, null, null] as const;
        if (better && worse && winner) {
          const first = better.canFinishFirst !== worse.canFinishFirst || better.canWinOutright !== worse.canWinOutright ||
            better.clinchedShare !== worse.clinchedShare || better.clinchedOutright !== worse.clinchedOutright;
          const placement = Object.values(results).some(Boolean) && (better.bestRank < worse.bestRank && better.bestRank <= 3 ||
            better.worstRank < worse.worstRank && better.worstRank <= 3);
          if (first || placement) {
            preferred = { team: team(winner), reason: advantage(better, worse) };
            priority = first ? 4 : 3;
            if (!interests.length) {
              const outcome = analysis.outcomes.find((row) => row.teamId === winner);
              const alternate = analysis.outcomes.find((row) => row.teamId !== winner);
              const rival = outcome?.rivals?.flatMap((row) => {
                if (row.entryId == null) return [];
                const standing = overall?.entries.find((entry) => entry.entryId === row.entryId);
                if (standing?.eliminated && selectedStanding?.canFinishFirst) return [];
                const immediate = Math.max(0, (alternate?.rivals?.find((other) => other.entryId === row.entryId)?.immediatePoints ?? 0) - row.immediatePoints);
                return immediate + row.futureCeilingLost > 0 ? [{ id: row.entryId, immediate, future: row.futureCeilingLost }] : [];
              }).sort((a, b) => (b.immediate + b.future) - (a.immediate + a.future))[0];
              if (rival) groupNote = `That result would cost ${label(rival.id)} ${possiblePoints(rival.immediate, rival.future)}.`;
            }
          }
        }
        if (!preferred && left.canFinishFirst !== right.canFinishFirst) {
          const winner = branches[left.canFinishFirst ? 0 : 1].teamId;
          groupNote = `A win by ${team(winner)} is the only result that keeps first place possible for this bracket.`;
          priority = 4;
        }
      }
      if (cohort && original && game.teams.includes(original) && !preferred && !groupNote) {
        const opposing = cohort.filter((entry) => entry.id !== selected.id && game.teams.some((id) => id !== original && entry.picks[game.gameId] === id));
        const matching = cohort.filter((entry) => entry.picks[game.gameId] === original).length;
        const points = analysis.exposure.find((row) => row.teamId === original)?.immediatePointsIfWinner ?? 0;
        const lateRound = (ordered.find((node) => node.id === game.gameId)?.roundOrder ?? 0) >= (final?.roundOrder ?? Infinity) - 1;
        if (points > 0 && opposing.length >= 2 && opposing.length > matching && (deep || lateRound)) {
          groupNote = `Most of the Group went the other way. A win by ${team(original)} would earn this bracket ${pointLabel(points)} while ${opposing.length} opposing picks would miss.`;
          priority = Math.max(priority, 1);
        }
      }
      if (!priority) return [];
      return [{
        ...game, teams: game.teams.map((id) => context.teamNames[id] ?? id),
        original: original ? team(original) : null,
        originalInMatchup: original !== null && game.teams.includes(original),
        interests, preferred, groupNote, priority,
      }];
    }).sort((a, b) => b.priority - a.priority || (a.scheduledAt ?? "9999").localeCompare(b.scheduledAt ?? "9999")),

  } : null;

  const competition = perspective === "competition" && cohort ? (() => {
    const consensus = deriveBracketConsensus(topology, cohort.map((entry) => ({
      id: entry.id, entrantId: "", lockedAt: null, picks: entry.picks, rulesSnapshot: entry.rulesSnapshot ?? null,
    })));
    const scores = new Map(cohort.map((entry) => [entry.id, scoreBracket(topology, entry.picks, results, entry.rules)]));
    const scored = cohort.map((entry) => ({ entry, score: scores.get(entry.id)! }));
    const currentLeaders = [...scored].sort((a, b) => b.score.pointsEarned - a.score.pointsEarned || a.entry.id - b.entry.id);
    const cohortScores = new Map(scored.map(({ entry, score }) => [entry, score]));
    const stories: InsightsStory[] = tournamentPickStories({ ordered, consensus, scored, team, label });
    for (const game of upcoming) {
      const branches = scenarios?.get(game.gameId)?.comparison?.outcomes ?? [];
      for (const branch of branches) {
        const winner = team(branch.teamId);
        const clinches = branch.entries.find((entry) => entry.newlyClinchedOutright);
        const eliminated = branch.entries.filter((entry) => entry.newlyEliminated);
        const key = `${game.gameId}-${branch.teamId}`;
        if (clinches) {
          stories.push({ key, gameId: game.gameId, priority: 100, headline: `${label(clinches.entryId)} can clinch first`,
            detail: `A win by ${winner} would clinch first for ${label(clinches.entryId)}.`,
            overlap: [`game:${game.gameId}`, `clinch:${clinches.entryId}`] });
        } else if (eliminated.length) {
          stories.push({ key, gameId: game.gameId, priority: 92, headline: `${winner} could eliminate ${eliminated.map((row) => label(row.entryId)).join(" and ")}`,
            detail: `A win by ${winner} would end the first-place hopes of ${eliminated.map((row) => label(row.entryId)).join(" and ")}. ${eliminated.map((row) => `${label(row.entryId)}: ${eliminationReason(row, { ...results, [game.gameId]: branch.teamId })}`).join(" ")}`,
            overlap: [`game:${game.gameId}`, ...eliminated.map(({ entryId }) => `eliminated:${entryId}`)] });
        } else {
          const needs = branch.entries.find((entry) => entry.requiresThisWinner);
          if (needs) stories.push({ key, gameId: game.gameId, priority: 83, headline: `${label(needs.entryId)} needs a win from ${winner}`,
            detail: `That result is necessary to keep a path to first open.`, overlap: [`game:${game.gameId}`, `eliminated:${needs.entryId}`] });
        }
      }

      // Count only later picks that would be knocked out by an official loss here.
      const analysis = deriveGameImplications({ topology, gameId: game.gameId, results, subject: cohort[0], rivals: cohort,
        currentScores: cohortScores });
      for (const exposure of analysis.exposure) {
        const teamId = exposure.teamId;
        const future = [exposure.currentFuturePoints, ...(exposure.rivalExposure ?? []).map((rival) => rival.currentFuturePoints)].filter(Boolean);
        const totalFuture = future.reduce((sum, points) => sum + points, 0);
        const totalImmediate = exposure.immediatePointsIfWinner + (exposure.rivalExposure ?? []).reduce((sum, row) => sum + row.immediatePointsIfWinner, 0);
        if (future.length >= 2 && future.length >= Math.ceil(cohort.length / 2) && totalFuture > totalImmediate) {
          stories.push({ key: `exposure-${game.gameId}-${teamId}`, gameId: game.gameId, priority: 61,
            headline: `The Group has a lot riding on ${team(teamId)}`,
            detail: `A loss would take ${possiblePoints(0, totalFuture)} off the board across ${future.length} brackets.`,
            overlap: [`game:${game.gameId}`, `team:${teamId}`] });
        }
      }
    }
    if (final && upcoming.some((game) => game.gameId === final.id) &&
        (overall?.entries.filter((entry) => entry.clinchedShareOnPoints && entry.tiebreakerCanDecideFirst).length ?? 0) >= 2) {
      stories.push({ key: "tiebreak", gameId: final.id, priority: 101,
        headline: "The championship score could decide first",
        detail: "At least two brackets are guaranteed to share first on points. The closest combined-score prediction could break the tie.",
        overlap: [`game:${final.id}`] });
    }
    const status = overall?.entries ?? [];
    const first = currentLeaders[0];
    const second = currentLeaders.find(({ entry }) => first && entry.id !== first.entry.id);
    if (first && second && first.score.pointsEarned !== second.score.pointsEarned) {
      for (const game of upcoming) {
        if (stories.some((story) => story.gameId === game.gameId && story.priority >= 80)) continue;
        const challenger = second.entry.picks[game.gameId];
        const leaderPick = first.entry.picks[game.gameId];
        const points = second.score.breakdown.find((row) => row.gameId === game.gameId)?.possiblePoints ?? 0;
        if (challenger && leaderPick && challenger !== leaderPick && game.teams.includes(challenger) && game.teams.includes(leaderPick) &&
            points > first.score.pointsEarned - second.score.pointsEarned) {
          stories.push({ key: `lead-${game.gameId}`, gameId: game.gameId, priority: 81,
            headline: `${label(second.entry.id)} could pass ${label(first.entry.id)}`,
            detail: `A win by ${team(challenger)} would put ${label(second.entry.id)} ahead on points from this game alone.`,
            overlap: [`game:${game.gameId}`] });
        }
      }
    }
    const complete = ordered.every(({ id }) => Boolean(results[id]));
    const rankings = complete ? rankBracketEntries(scored, officialTotal,
      ({ entry, score }) => ({ points: score.pointsEarned, rules: entry.rulesSnapshot, frozenPrediction: entry.frozenPrediction }), (a, b) => a.entry.id - b.entry.id) : [];
    const leader = rankings[0];
    return {
      total: cohort.length,
      hasResults: Object.values(results).some(Boolean),
      stories: selectInsightsStories(stories),
      championshipSummary: bracketChampionshipSummary(consensus.champion, cohort.length, team),
      champions: consensus.champion.map((row) => ({ team: team(row.teamId), count: row.count,
        status: final && results[final.id] === row.teamId ? "Won" : final && scored.every(({ entry, score }) => entry.picks[final.id] !== row.teamId ||
            ["eliminated", "incorrect"].includes(score.breakdown.find((pick) => pick.gameId === final.id)?.status ?? "")) ? "Out" : null })),
      contenders: status.filter((entry) => !entry.eliminated && !entry.clinchedOutright).length,
      eliminated: status.filter((entry) => entry.eliminated).length,
      race: status.map((row) => ({ label: label(row.entryId), eliminated: row.eliminated,
        outlook: outlook(row), reason: row.eliminated ? eliminationReason(row) : row.onlyTieOnPoints && row.tiebreakerCanDecideFirst
          ? "Needs a tie on bracket points and a favorable championship total." : null,
        necessary: upcoming.flatMap((game) => scenarios?.get(game.gameId)?.comparison?.outcomes.filter((branch) => branch.entries.some((entry) => entry.entryId === row.entryId && entry.requiresThisWinner)).map((branch) => team(branch.teamId)) ?? []),
      })),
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
