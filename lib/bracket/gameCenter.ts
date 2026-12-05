import type { LiveScoreGame } from "@/components/live-scores/LiveScoreCard";
import type { FootballGameDetail } from "@/components/live-scores/FootballGameCenter";
import type { BracketLiveScoreCardGame } from "@/components/bracket/BracketLiveScoreCard";

export type BracketGameCenterMatchup = BracketLiveScoreCardGame;

/** Empty provider identity, scores and kickoff are intentional. Always passed with an external request. */
export function unboundBracketGame(matchup?: BracketGameCenterMatchup): LiveScoreGame {
  const team = (side: "a" | "b") => {
    const actual = matchup?.participants[side].team;
    return { id: actual?.providerTeamId ?? "", displayName: actual?.displayName ?? "TBD", abbreviation: actual?.abbreviation ?? null,
      logo: actual?.logoUrl ?? null, rank: actual?.seed ?? null, record: null, conferenceId: null, score: null, winner: false };
  };
  return { espnEventId: "", name: "CFP tournament game", shortName: null, kickoffAt: matchup?.scheduledAt ?? "",
    awayTeam: team("a"), homeTeam: team("b"), status: matchup?.officialStatus === "final" ? "post" : matchup?.officialStatus === "in_progress" ? "in" : "pre",
    completed: matchup?.officialStatus === "final", winnerTeamId: null, odds: null, statusDetail: null };
}

export function bracketGameStatus(officialStatus?: string, providerStatus?: string, scoringPending = false) {
  if (officialStatus === "final") return scoringPending ? "Final · Updating brackets" : "Final";
  if (providerStatus === "post") return "Final · Updating brackets";
  if (providerStatus === "in" || officialStatus === "in_progress") return "Live";
  return "Scheduled";
}

/** Keep the CFP score card on the saved result when ESPN still shows an older final. */
export function bracketScoreCardGame(game: LiveScoreGame, matchup: BracketGameCenterMatchup): LiveScoreGame {
  const official = matchup.officialStatus === "final" ? matchup.officialScore : null;
  if (!official || game.homeTeam.id === game.awayTeam.id ||
      ![game.homeTeam.id, game.awayTeam.id].every((id) => id === official.homeTeamId || id === official.awayTeamId)) return game;
  const winnerTeamId = official.homeScore > official.awayScore ? official.homeTeamId : official.awayTeamId;
  const team = (row: LiveScoreGame["homeTeam"]) => ({
    ...row, score: row.id === official.homeTeamId ? official.homeScore : official.awayScore, winner: row.id === winnerTeamId,
  });
  return { ...game, status: "post", completed: true, winnerTeamId, homeTeam: team(game.homeTeam), awayTeam: team(game.awayTeam) };
}

export function bracketMatchupFacts(matchup: BracketGameCenterMatchup | undefined, game: LiveScoreGame | null, detail?: FootballGameDetail | null) {
  const competition = detail?.header?.competitions?.[0];
  const providerState = competition?.status?.type?.state ?? game?.status;
  const official = matchup?.officialStatus === "final";
  const status = bracketGameStatus(matchup?.officialStatus, providerState, matchup?.scoringPending);
  const scheduledAt = matchup?.scheduledAt ?? (game?.kickoffAt || null);
  const participants = (["a", "b"] as const).map((side, index) => {
    const actual = matchup?.participants[side];
    const provider = actual?.team ? [game?.awayTeam, game?.homeTeam].find((team) => team?.id === actual.team?.providerTeamId)
      : index === 0 ? game?.awayTeam : game?.homeTeam;
    const id = actual?.team?.providerTeamId ?? provider?.id;
    const competitor = competition?.competitors?.find((row) => String(row.team?.id ?? row.id) === id);
    const officialScore = matchup?.officialScore;
    const storedScore = officialScore && id === officialScore.homeTeamId ? officialScore.homeScore
      : officialScore && id === officialScore.awayTeamId ? officialScore.awayScore : null;
    return { name: actual?.team?.displayName ?? (actual?.status === "unresolved" ? "TBD" : provider?.displayName ?? "TBD"),
      sourceLabel: actual?.status === "unresolved" ? actual.sourceLabel : undefined,
      seed: actual?.team?.seed ?? null, logoUrl: actual?.team?.logoUrl ?? provider?.logo ?? null,
      score: storedScore ?? (game && providerState !== "pre" ? competitor?.score ?? provider?.score ?? null : null) };
  });
  return { status, scheduledAt, providerState, participants, official };
}
