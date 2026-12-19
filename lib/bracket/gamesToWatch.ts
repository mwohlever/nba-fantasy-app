import { probabilityPercent } from "./probabilityPresentation";
import { implicationTeamName, pointLabel, possiblePoints } from "./implicationCopy";
import type { BracketGameCenterMatchup } from "./gameCenter";
import type { ImplicationsResponse, ImplicationSubject } from "./gameImplications.server";
import type { LiveScoreGame } from "@/components/live-scores/LiveScoreCard";
import { competitionStory } from "./competitionStory";
import { gameStory } from "./gameStory";
import { bracketLiveSearch } from "./liveState";

export type WatchGame = {
  gameId: string;
  participants: Array<{ name: string; seed?: number }>;
  scheduledAt: string | null;
  status: "scheduled" | "live" | "updating";
  headline: string;
  explanation: string;
};

export type GamesToWatchResponse = Pick<ImplicationsResponse, "contestId" | "groupId" | "subjects" | "subject" | "poolState" | "readiness"> & {
  games: WatchGame[];
};

export function watchGameHref(contestId: string, gameId: string, subject: ImplicationSubject) {
  const query = bracketLiveSearch("", { gameId, tab: "implications", subject });
  return `/bracket-challenge/${encodeURIComponent(contestId)}/live?${query}`;
}

type WatchInput = {
  response: ImplicationsResponse;
  matchup: BracketGameCenterMatchup;
  provider: LiveScoreGame | null;
  roundOrder?: number;
};

/** Orders editorial reasons, not odds. Exact standings enhance the same pick-based story inputs. */
export function rankGamesToWatch(inputs: WatchInput[]): WatchGame[] {
  const active = inputs.filter(({ response }) => response.game?.officialStatus !== "final" && !response.game?.officialWinner);
  const round = Math.min(...active.map(({ roundOrder }) => roundOrder ?? 0));
  const current = active.filter(({ roundOrder }) => (roundOrder ?? 0) === round);
  const earliest = Math.min(...current.map(({ matchup }) => Date.parse(matchup.scheduledAt ?? "")).filter(Number.isFinite));
  return current.filter(({ matchup, provider }) => provider?.status === "in" || provider?.status === "post" || !matchup.scheduledAt || Date.parse(matchup.scheduledAt) <= earliest + 48 * 60 * 60 * 1000).flatMap<WatchGame & { priority: number; ownStakes: number; probabilitySwing: number; order: number }>(({ response, matchup, provider }, order) => {
    const { game, subject, analysis } = response;
    if (!game || !subject || !analysis || game.officialWinner || game.officialStatus === "final" || subject.snapshotStatus === "pending") return [];
    const { a, b } = matchup.participants;
    if (!analysis.matchupConfirmed || a.status !== "resolved" || b.status !== "resolved" || !a.team || !b.team) return [];
    const groupAvailable = response.contestLock?.locked && response.poolState === "available" && subject.snapshotStatus === "frozen";
    const visible = groupAvailable ? response : { ...response, poolState: "pre_lock" as const };
    const story = gameStory(visible, provider);
    if (!story) return [];
    const exact = groupAvailable ? competitionStory(response) : null;
    const branches = exact ? response.competitionScenarios?.comparison?.outcomes ?? [] : [];
    const own = subject.isAccountOwner;
    const possessive = own ? "Your" : `${subject.entrantName}’s`;
    const current = analysis.entryStates.find((entry) => entry.isSubject);
    const name = (id: string) => implicationTeamName(response.teamNames, id);
    const rivalName = (id: number | null, fallback: string) => {
      const rival = response.subjects.find((entry) => entry.entryId === id);
      return rival && response.subjects.filter((entry) => entry.entrantId === rival.entrantId).length === 1
        ? rival.entrantName : rival?.label ?? fallback;
    };
    const picked = analysis.exposure.find((entry) => entry.pickedHere && entry.confirmedParticipant);
    const path = analysis.exposure.find((entry) => entry.teamId === current?.championPick && entry.currentFuturePoints > 0)
      ?? analysis.exposure.filter((entry) => entry.currentFuturePoints > 0)
        .sort((left, right) => right.currentFuturePoints - left.currentFuturePoints)[0];
    const immediate = picked?.immediatePointsIfWinner ?? 0;
    const ownStakes = (path?.currentFuturePoints ?? 0) + immediate;
    const status = story.phase === "provider_final" ? "updating"
      : story.phase === "live" ? "live" : "scheduled";

    let priority = 0;
    let headline = "";
    let explanation = "";
    let probabilityStory = false;
    if (exact?.tiebreakerDecisive) {
      priority = 100;
      headline = exact.headline!;
      explanation = "Either winner can leave first place tied on bracket points. The closest combined-score prediction can break the tie.";
    } else if (branches.some((branch) => branch.entries.some((entry) => entry.entryId === subject.entryId &&
      (entry.newlyEliminated || entry.newlyClinchedOutright || entry.requiresThisWinner)))) {
      priority = 110;
      const outcomes = Object.values(exact?.cards ?? {});
      headline = exact?.headline ?? `${possessive} path to first could change here.`;
      explanation = (story.highlightedTeamId && exact?.cards[story.highlightedTeamId]) || outcomes[0] ||
        "This result can change which paths to first are still open.";
    } else if (exact && branches.some((branch) => branch.entries.some((entry) => entry.entryId === subject.entryId &&
      (entry.newlyClinchedShareOnPoints || entry.newlyLostOutright)))) {
      priority = 95;
      headline = `${possessive} chances at first change here.`;
      explanation = (story.highlightedTeamId && exact.cards[story.highlightedTeamId]) || Object.values(exact.cards)[0] || exact.current;
    } else if (path && current?.championStatus === "pending" && path.teamId === current.championPick) {
      priority = 85;
      headline = `${possessive} championship pick is on the line.`;
      explanation = `A loss by ${name(path.teamId)} would cost this bracket ${possiblePoints(path.immediatePointsIfWinner, path.currentFuturePoints)}.`;
    } else if (exact && branches.some((branch) => branch.entries.some((entry) => entry.entryId !== subject.entryId &&
      (entry.newlyEliminated || entry.newlyClinchedOutright)))) {
      priority = 80;
      headline = exact.headline ?? "First place could change hands here.";
      explanation = (story.highlightedTeamId && exact.cards[story.highlightedTeamId]) ||
        Object.values(exact.cards).find((line) => line !== headline) || "";
    } else if (groupAvailable && (analysis.otherEntries ?? 0) > 0 && picked?.selectedCount === 1 && immediate > 0 &&
      a.team.seed && b.team.seed && (picked.teamId === a.team.providerTeamId ? a.team.seed > b.team.seed : b.team.seed > a.team.seed)) {
      priority = 75;
      headline = `${possessive} bracket stands alone on ${name(picked.teamId)}.`;
      explanation = `An upset by ${name(picked.teamId)} means only this bracket would earn ${pointLabel(immediate)}.`;
    } else if (groupAvailable && picked && (current?.earned ?? 0) > 0) {
      const near = analysis.outcomes.find((outcome) => outcome.teamId === picked.teamId)?.rivals?.find((rival) => {
        const standing = analysis.entryStates.find((entry) => entry.entryId === rival.entryId);
        return standing && standing.gamePick && standing.gamePick !== picked.teamId && !response.competitionScenarios?.current.entries.some((entry) => entry.entryId === rival.entryId && entry.eliminated) && rival.immediateDifference > 0 && Math.abs(standing.earned - (current?.earned ?? 0)) <= rival.immediateDifference;
      });
      if (near) {
        priority = 70;
        headline = `${name(picked.teamId)} could help ${own ? "you" : subject.entrantName} gain ground on ${rivalName(near.entryId, near.label)}.`;
        explanation = `A win by ${name(picked.teamId)} would gain this bracket ${near.immediateDifference} ${near.immediateDifference === 1 ? "point" : "points"} on that rival.`;
      }
    }
    if (!priority && path) {
      const finalist = path.futurePicks.some((pick) => ["semifinal", "semifinals", "semi"].includes(pick.roundKey));
      if (finalist || path.futurePicks.length >= 2) {
        priority = finalist ? 72 : 60;
        headline = finalist ? `A loss by ${name(path.teamId)} would end ${own ? "your" : `${subject.entrantName}’s`} finalist pick.`
          : `${possessive} bracket has ${path.futurePicks.length} later picks riding on ${name(path.teamId)}.`;
        explanation = `A loss would cost this bracket ${possiblePoints(path.immediatePointsIfWinner, path.currentFuturePoints)}.`;
      }
    }
    if (!priority && groupAvailable && picked) {
      const rival = picked.rivalExposure?.find((entry) => entry.pickedHere &&
        entry.currentFuturePoints > picked.currentFuturePoints &&
        entry.currentFuturePoints - picked.currentFuturePoints >= 2 * immediate &&
        entry.futurePicks.length >= 2);
      if (rival) {
        priority = 58;
        const rivalLabel = rivalName(rival.entryId, rival.label);
        headline = `${rivalLabel} needs ${name(picked.teamId)} to go farther.`;
        explanation = `A loss would cost ${rivalLabel} ${possiblePoints(rival.immediatePointsIfWinner, rival.currentFuturePoints)}, compared with ${possiblePoints(immediate, picked.currentFuturePoints)} for this bracket.`;
      }
    }
    const forecast = groupAvailable ? response.probability?.forecast : undefined;
    const conditional = forecast?.status === "available" ? forecast.conditional.find((item) => item.gameId === game.gameId) : undefined;
    const chances = conditional?.outcomes.flatMap((outcome) => {
      const entry = outcome.entries.find((row) => row.entryId === subject.entryId);
      return entry ? [{ teamId: outcome.teamId, chance: entry.firstOrShared }] : [];
    }).sort((left, right) => right.chance - left.chance);
    const probabilitySwing = chances?.length === 2 ? chances[0].chance - chances[1].chance : 0;
    if (chances?.length === 2 && probabilitySwing >= 0.08) {
      const swing = probabilitySwing;
      if (priority < 95) {
        priority = Math.max(priority, 76 + Math.min(14, swing * 30));
        probabilityStory = true;
        headline = picked && picked.teamId !== chances[0].teamId
          ? `${name(chances[0].teamId)} could help despite ${own ? "your" : possessive} original pick.`
          : `A win by ${name(chances[0].teamId)} gives ${own ? "you" : subject.entrantName} a better shot at 1st.`;
        explanation = `A win by ${name(chances[0].teamId)} would give this bracket an estimated ${probabilityPercent(chances[0].chance)} chance of 1st, compared with ${probabilityPercent(chances[1].chance)} after a win by ${name(chances[1].teamId)}.`;
      }
    }
    if (!priority) return [];

    // State the current lead separately from the conditional stakes.
    if (status !== "scheduled" && story.highlightedTeamId) {
      const leader = name(story.highlightedTeamId);
      const consequence = probabilityStory ? explanation : exact?.cards[story.highlightedTeamId] || explanation;
      explanation = `${status === "live" ? `The lead belongs to ${leader}` : `${leader} finished ahead`}.${consequence ? ` ${consequence}` : ""}`;
    }
    if (explanation === headline) explanation = "";
    const participants = [a.team, b.team].map((team) => ({
      name: team.displayName,
      seed: team.seed,
    }));
    return [{ gameId: game.gameId, participants, scheduledAt: matchup.scheduledAt, status, headline, explanation,
      priority, ownStakes, probabilitySwing, order }];
  }).sort((a, b) => (b.status === "live" ? 1 : 0) - (a.status === "live" ? 1 : 0) || b.priority - a.priority ||
    b.probabilitySwing - a.probabilitySwing || b.ownStakes - a.ownStakes || (a.scheduledAt ?? "9999").localeCompare(b.scheduledAt ?? "9999") || a.order - b.order)
    .slice(0, 3)
    .map(({ gameId, participants, scheduledAt, status, headline, explanation }) => ({ gameId, participants, scheduledAt, status, headline, explanation }));
}
