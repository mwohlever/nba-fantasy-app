import type { ImplicationEntry } from "./gameImplications";
import { usesChampionshipTiebreaker } from "./ranking";
import { pointLabel } from "./implicationCopy";
import type { deriveBracketConsensus } from "./insights";
import type { BracketGame, BracketScore } from "./types";

export type InsightsStory = {
  key: string;
  priority: number;
  headline: string;
  detail?: string;
  gameId?: string;
  overlap: string[];
};

type Entry = ImplicationEntry & { id: number };
type ScoredEntry = { entry: Entry; score: BracketScore };
type Consensus = ReturnType<typeof deriveBracketConsensus>;
const names = (items: string[]) => items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;

export function bracketChampionshipSummary(champions: Consensus["champion"], total: number, team: (id: string) => string) {
  if (total < 2 || !champions.length) return null;
  const made = champions.reduce((sum, row) => sum + row.count, 0);
  const [top, next] = champions;
  if (made === total && champions.length === total) return `All ${total} brackets picked different champions.`;
  if (top.count === total) return `Every bracket picked ${team(top.teamId)} to win it all.`;
  if (top.count >= 2 && top.count > (next?.count ?? 0)) return `${team(top.teamId)} is the most popular title pick, with ${top.count} of ${total} brackets.`;
  return null;
}

export function tournamentPickStories(input: {
  ordered: BracketGame[];
  consensus: Consensus;
  scored: ScoredEntry[];
  team: (id: string) => string;
  label: (id: number) => string;
}): InsightsStory[] {
  const { ordered, consensus, scored, team, label } = input;
  const total = scored.length;
  const final = ordered.at(-1);
  if (!final || total < 2) return [];
  if (ordered.every((game) => {
    const pick = scored[0].entry.picks[game.id];
    return pick && scored.every(({ entry }) => entry.picks[game.id] === pick);
  })) {
    return [{ key: "identical-field", priority: 73, headline: "Every bracket picked the same winners",
      detail: `The Group agreed on all ${ordered.length} games.`, overlap: ["similar-pair"] }];
  }
  const stories: InsightsStory[] = [];
  const uniqueByStage = new Map<string, InsightsStory[]>();
  const scoreById = new Map(scored.map((row) => [row.entry.id, row.score]));
  const consensusByGame = new Map(consensus.games.map((game) => [game.gameId, game]));
  const roundKeys = [...new Set(ordered.map((node) => node.roundKey))];
  const firstRound = ordered.filter((game) => game.roundKey === roundKeys[0]);
  const deeper = ordered.filter((node) => node.roundOrder >= final.roundOrder - 2);
  const alive = (entryId: number, gameId: string) =>
    scoreById.get(entryId)?.breakdown.find((row) => row.gameId === gameId)?.status === "pending";

  for (const { entry } of scored) {
    const lone = firstRound.filter((node) => {
      const pick = entry.picks[node.id];
      const counts = consensusByGame.get(node.id)?.teams;
      return pick && counts?.some((row) => row.teamId === pick && row.count === 1) &&
        counts.some((row) => row.teamId !== pick && row.count === total - 1);
    });
    if (total >= 3 && lone.length >= 2) stories.push({
      key: `contrarian-${entry.id}`, priority: lone.length === firstRound.length ? 72 : 57,
      headline: `${label(entry.id)} went against the Group in the first round`,
      detail: `In ${lone.length} of ${firstRound.length} games, the other ${total - 1} brackets agreed on a winner and this bracket picked the opponent.`,
      overlap: [`early-entry:${entry.id}`],
    });
  }

  for (const node of deeper) {
    for (const row of consensusByGame.get(node.id)?.teams ?? []) {
      const holders = scored.filter(({ entry }) => entry.picks[node.id] === row.teamId);
      const school = team(row.teamId);
      const champion = node.id === final.id;
      const finalist = node.roundOrder === final.roundOrder - 1;
      const reached = champion ? "win the title" : finalist ? "reach the championship" : "reach the semifinals";
      const stage = champion ? "title" : finalist ? "finalist" : "semifinalist";
      if (row.unique && (!champion || consensus.champion.length < total)) {
        const holder = holders[0].entry;
        if (total < 3) continue;
        const stillAlive = alive(holder.id, node.id);
        const ruledOut = ["eliminated", "incorrect"].includes(scoreById.get(holder.id)?.breakdown.find((pick) => pick.gameId === node.id)?.status ?? "");
        const picks = uniqueByStage.get(stage) ?? [];
        picks.push({
          key: `unique-${node.id}-${row.teamId}`, priority: (champion ? 70 : finalist ? 66 : 48) - (ruledOut ? 22 : 0),
          headline: `${label(holder.id)} alone picked ${school} to ${reached}`,
          detail: stillAlive ? `That ${stage} pick is still in play.` : ruledOut ? `That ${stage} pick can no longer score.` : undefined,
          overlap: [`team:${row.teamId}`, `deep-entry:${holder.id}`],
        });
        uniqueByStage.set(stage, picks);
      } else if (!champion && row.count >= Math.max(2, Math.ceil(total * 0.75)) && holders.some(({ entry }) => alive(entry.id, node.id))) {
        const points = holders.reduce((sum, { entry, score }) => sum + (alive(entry.id, node.id)
          ? score.breakdown.find((pick) => pick.gameId === node.id)?.possiblePoints ?? 0 : 0), 0);
        if (points > 0) stories.push({
          key: `shared-${node.id}-${row.teamId}`, priority: finalist ? 56 : 46,
          headline: row.unanimous ? `Every bracket picked ${school} to ${reached}` : `A popular path runs through ${school}`,
          detail: `${row.unanimous ? "" : `${row.count} of ${total} brackets picked ${school} to ${reached}. `}That pick is still worth ${pointLabel(points)} across the Group.`,
          overlap: [`team:${row.teamId}`, `shared:${stage}`],
        });
      }
    }
  }

  for (const [stage, picks] of uniqueByStage) {
    if (picks.length === 1) {
      stories.push(picks[0]);
    } else {
      const highlights = [...picks].sort((a, b) => b.priority - a.priority).slice(0, 2);
      stories.push({
        key: `unique-${stage}-roundup`, priority: highlights[0].priority,
        headline: stage === "title" ? `${picks.length} teams had just one title pick`
          : `${picks.length} teams had just one bracket picking them to reach the ${stage === "finalist" ? "final" : "semifinals"}`,
        detail: highlights.map((story) => `${story.headline}.${story.detail?.includes("no longer") ? ` ${story.detail}` : ""}`).join(" "),
        overlap: highlights.flatMap((story) => story.overlap),
      });
    }
  }

  for (const [i, { entry: left }] of scored.entries()) {
    for (const { entry: right } of scored.slice(i + 1)) {
      const compared = ordered.filter((game) => left.picks[game.id] && right.picks[game.id]);
      const same = compared.filter((game) => left.picks[game.id] === right.picks[game.id]);
      const opposed = firstRound.filter((game) => left.picks[game.id] && right.picks[game.id] && left.picks[game.id] !== right.picks[game.id]);
      const pair = names([label(left.id), label(right.id)]);
      if (compared.length >= 6 && same.length / compared.length >= 0.8) {
        const differences = ordered.filter((game) => left.picks[game.id] !== right.picks[game.id]);
        const sameRules = ordered.every((game) => left.rules[game.roundKey] === right.rules[game.roundKey]);
        const detail = differences.map((game) => {
          const a = left.picks[game.id], b = right.picks[game.id];
          const leftScore = scoreById.get(left.id)?.breakdown.find((row) => row.gameId === game.id);
          const rightScore = scoreById.get(right.id)?.breakdown.find((row) => row.gameId === game.id);
          const settled = leftScore?.status === "correct" || rightScore?.status === "correct";
          return `${label(left.id)} picked ${a ? team(a) : "no winner"} and ${label(right.id)} picked ${b ? team(b) : "no winner"}${settled ? `; ${label(leftScore?.status === "correct" ? left.id : right.id)} earned ${pointLabel(leftScore?.status === "correct" ? left.rules[game.roundKey] : right.rules[game.roundKey])}` : ""}.`;
        }).join(" ");
        const tied = sameRules && differences.length === 0 && usesChampionshipTiebreaker(left.rulesSnapshot) && usesChampionshipTiebreaker(right.rulesSnapshot);
        const consequence = tied ? `Their points will always match. Championship predictions: ${left.frozenPrediction ?? "none"} and ${right.frozenPrediction ?? "none"}.`
          : sameRules && differences.length === 1 ? "Every other pick earns the same points, so this is the only game that can separate them on points." : "";

        stories.push({
          key: `similar-${left.id}-${right.id}`, priority: same.length / compared.length >= 0.9 ? 73 : 53,
          headline: `${pair} built ${same.length === ordered.length ? "the same bracket" : "almost the same bracket"}`,
          detail: `They agreed on ${same.length} of the ${compared.length} games both picked${left.picks[final.id] && right.picks[final.id] && left.picks[final.id] !== right.picks[final.id] ? ", but picked different champions" : ""}. ${detail} ${consequence}`.trim(),
          overlap: ["similar-pair"],
        });
      }
      if (opposed.length >= 3) stories.push({
        key: `opposed-${left.id}-${right.id}`, priority: 52,
        headline: `${pair} took different first-round paths`,
        detail: `They picked opposite winners in ${opposed.length} of the ${firstRound.length} first-round games.`,
        overlap: ["opposed-pair", `early-entry:${left.id}`, `early-entry:${right.id}`],
      });
    }
  }
  return stories;
}

export function selectInsightsStories(stories: InsightsStory[]) {
  const covered = new Set<string>();
  return [...stories].sort((a, b) => b.priority - a.priority).filter((story) => {
    if (story.overlap.some((key) => covered.has(key))) return false;
    story.overlap.forEach((key) => covered.add(key));
    return true;
  }).slice(0, 5);
}
