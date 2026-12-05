import type { BracketGameCenterMatchup } from "./gameCenter";
import type { ImplicationsResponse, ImplicationSubject } from "./gameImplications.server";
import type { LiveScoreGame } from "@/components/live-scores/LiveScoreCard";
import { competitionStory } from "./competitionStory";
import { gameImplicationsNarrative } from "./implicationsNarrative";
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
};

/** Orders editorial reasons, not odds. Exact standings enhance the same pick-based story inputs. */
export function rankGamesToWatch(inputs: WatchInput[]): WatchGame[] {
  return inputs.flatMap<WatchGame & { priority: number; ownStakes: number; order: number }>(({ response, matchup, provider }, order) => {
    const { game, subject, analysis } = response;
    if (!game || !subject || !analysis || game.officialWinner || game.officialStatus === "final" || subject.snapshotStatus === "pending") return [];
    const groupAvailable = response.contestLock?.locked && response.poolState === "available" && subject.snapshotStatus === "frozen";
    const visible = groupAvailable ? response : { ...response, poolState: "pre_lock" as const };
    const story = gameImplicationsNarrative(visible, provider)?.story;
    if (!story) return [];
    const exact = groupAvailable ? competitionStory(response) : null;
    const branches = analysis.matchupConfirmed && groupAvailable ? response.competitionScenarios?.comparison?.outcomes ?? [] : [];
    const own = subject.isAccountOwner;
    const possessive = own ? "Your" : `${subject.entrantName}’s`;
    const current = analysis.entryStates.find((entry) => entry.isSubject);
    const name = (id: string) => response.teamNames[id] ?? id;
    const picked = analysis.exposure.find((entry) => entry.pickedHere);
    const future = Math.max(0, ...analysis.exposure.map((entry) => entry.currentFuturePoints));
    const immediate = picked?.immediatePointsIfWinner ?? 0;
    const ownStakes = future + immediate;
    const status = story.phase === "provider_final" ? "updating" : story.phase === "live" ? "live" : "scheduled";

    // Each recommendation gets its strongest reason; ties favor the selected bracket's exposure.
    let priority = 0;
    let headline = story.main.headline;
    let explanation = story.main.body;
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
    } else if (current?.championStatus === "pending" && analysis.exposure.some((entry) => entry.teamId === current.championPick) && analysis.matchupConfirmed) {
      priority = 85;
      if (status === "scheduled") {
        headline = `${possessive} championship pick is on the line.`;
        explanation = `A ${name(current.championPick!)} loss would end that pick${future ? ` and put ${future} points from later games out of reach` : ""}.`;
      }
    } else if (exact && branches.some((branch) => branch.entries.some((entry) => entry.entryId !== subject.entryId &&
      (entry.newlyEliminated || entry.newlyClinchedOutright)))) {
      priority = 80;
      headline = exact.headline ?? "First place could change hands here.";
      explanation = (story.highlightedTeamId && exact.cards[story.highlightedTeamId]) ||
        Object.values(exact.cards).find((line) => line !== headline) || "This game can end a rival’s path to first or secure it.";
    } else if (analysis.matchupConfirmed && groupAvailable && picked?.selectedCount === 1 &&
      matchup.participants.a.team?.seed && matchup.participants.b.team?.seed &&
      (picked.teamId === matchup.participants.a.team.providerTeamId
        ? matchup.participants.a.team.seed > matchup.participants.b.team.seed
        : matchup.participants.b.team.seed > matchup.participants.a.team.seed)) {
      priority = 75;
      headline = `${possessive} bracket stands alone on ${name(picked.teamId)}.`;
      explanation = `A ${name(picked.teamId)} upset would award ${immediate} points to this bracket.`;
    } else if (analysis.matchupConfirmed && groupAvailable && picked) {
      const near = analysis.outcomes.find((outcome) => outcome.teamId === picked.teamId)?.rivals?.find((rival) => {
        const standing = analysis.entryStates.find((entry) => entry.entryId === rival.entryId);
        return standing && !response.competitionScenarios?.current.entries.some((entry) => entry.entryId === rival.entryId && entry.eliminated) && rival.immediateDifference > 0 && Math.abs(standing.earned - (current?.earned ?? 0)) <= rival.immediateDifference;
      });
      if (near) {
        priority = 70;
        const rival = response.subjects.find((entry) => entry.entryId === near.entryId);
        const rivalName = rival && response.subjects.filter((entry) => entry.entrantId === rival.entrantId).length === 1 ? rival.entrantName : rival?.label;
        headline = rivalName ? `${possessive} pick could gain ground on ${rivalName}.` : `${possessive} pick could gain ground.`;
        explanation = `A ${name(picked.teamId)} win is worth ${near.immediateDifference} more points to this bracket in this game.`;
      }
    }
    if (!priority && analysis.matchupConfirmed && groupAvailable && !story.significance.lowImpact &&
      ["unique_champion", "shared_dependency", "elimination_threat", "conflict", "eliminated_interest"].includes(story.significance.primary.kind)) {
      priority = 58;
    }
    if (!priority && ownStakes > 0 && analysis.subject.eligibleToScore &&
      (!story.significance.lowImpact || !groupAvailable || future > 0)) {
      priority = analysis.matchupConfirmed ? 42 : 20;
      if (!analysis.matchupConfirmed && picked) {
        headline = `${possessive} bracket has ${name(picked.teamId)} winning this round.`;
        explanation = "The matchup depends on earlier results.";
      }
    }
    const sharedStakes = groupAvailable && (analysis.otherEntries ?? 0) > 0 && !analysis.futureSplits.length &&
      analysis.exposure.every((entry) => entry.rivalExposure?.every((rival) =>
        rival.immediatePointsIfWinner === entry.immediatePointsIfWinner &&
        rival.currentFuturePoints === entry.currentFuturePoints));
    if (!priority || sharedStakes && priority < 95 && priority !== 80) return [];

    // A current lead is useful context without turning provisional points into earned points.
    if (status !== "scheduled" && story.highlightedTeamId) {
      const teamId = story.highlightedTeamId;
      const leader = name(teamId);
      const provisional = analysis.outcomes.find((outcome) => outcome.teamId === teamId)?.subject.immediatePoints;
      const condition = status === "live" ? "If the lead holds" : "If the result is confirmed";
      const leadExplanation = exact?.tiebreakerDecisive ? explanation : exact?.cards[teamId] ||
        story.main.body || (provisional === undefined ? "" : `${condition}, this bracket would earn ${provisional} points here.`);
      explanation = `${leader} ${status === "live" ? "are ahead" : "finished ahead"}. ${leadExplanation || "The bracket impact depends on the final result."}`;
    }
    if (explanation === headline) explanation = "";
    const participants = [matchup.participants.a, matchup.participants.b].map((side) => ({
      name: side.team?.displayName ?? side.sourceLabel ?? "To be determined",
      seed: side.team?.seed,
    }));
    return [{ gameId: game.gameId, participants, scheduledAt: matchup.scheduledAt, status, headline, explanation,
      priority, ownStakes, order }];
  }).sort((a, b) => b.priority - a.priority || (b.status === "live" ? 1 : 0) - (a.status === "live" ? 1 : 0) ||
    b.ownStakes - a.ownStakes || (a.scheduledAt ?? "9999").localeCompare(b.scheduledAt ?? "9999") || a.order - b.order)
    .map(({ gameId, participants, scheduledAt, status, headline, explanation }) => ({ gameId, participants, scheduledAt, status, headline, explanation }));
}
