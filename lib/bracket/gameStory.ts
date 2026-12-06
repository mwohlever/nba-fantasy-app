import { implicationTeamName, pointLabel, possiblePoints } from "./implicationCopy";
import type { ImplicationsResponse } from "./gameImplications.server";
import type { LiveScoreGame } from "@/components/live-scores/LiveScoreCard";
import { gameSignificance, type StoryCandidate } from "./gameSignificance";

const join = (items: string[]) => items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
const round = (key: string) => key.replaceAll("_", " ");

export function gameStory(data: ImplicationsResponse, provider?: LiveScoreGame | string | null) {
  const a = data.analysis, subject = data.subject;
  if (!a || !subject) return null;
  const allowGroup = data.poolState === "available" && a.otherEntries !== null;
  const significance = gameSignificance(a, allowGroup);
  const own = subject.isAccountOwner, person = subject.entrantName;
  const who = own ? "You" : person, possessive = own ? "your" : `${person}’s`;
  const team = (id: string) => implicationTeamName(data.teamNames, id);
  const entry = (id: number | null) => {
    if (id === subject.entryId) return own ? "You" : person;
    const row = data.subjects.find((row) => row.entryId === id);
    return row ? data.subjects.filter((other) => other.entrantId === row.entrantId).length > 1 ? row.label : row.entrantName : "Another entry";
  };
  const entryPossessive = (id: number | null) => id === subject.entryId ? possessive : `${entry(id)}’s`;
  const personal = a.entryStates.find((row) => row.isSubject)!;
  const pointsAtRisk = (teamId: string | undefined, entryId: number | null, futureOverride?: number) => {
    const exposure = a.exposure.find((row) => row.teamId === teamId);
    const pick = entryId === subject.entryId ? exposure : exposure?.rivalExposure?.find((row) => row.entryId === entryId);
    const future = futureOverride ?? pick?.futurePicks.reduce((sum, row) => sum + row.points, 0) ?? 0;
    const immediate = pick?.immediatePointsIfWinner ?? 0;
    return immediate + future ? possiblePoints(immediate, future) : "";
  };
  const describe = (candidate: StoryCandidate) => {
    const t = candidate.teamId ? team(candidate.teamId) : "";
    const id = candidate.entryIds?.[0] ?? subject.entryId;
    const risk = pointsAtRisk(candidate.teamId, id, candidate.points);
    switch (candidate.kind) {
      case "low_impact": {
        const unanimous = allowGroup ? a.exposure.find((row) => row.selectedCount === a.totalEntries) : null;
        const split = allowGroup ? a.futureSplits[0] : null;
        return { headline: unanimous ? `Everyone picked ${team(unanimous.teamId)} here.` : allowGroup ? "There isn’t much separating the brackets in this game." : `${own ? "You have" : `${person} has`} no points left in this matchup.`,
          body: allowGroup ? split ? `The picks split in the ${round(split.roundKey)}: ${join(split.teams.map((row) => team(row.teamId)))}. This game itself awards the same points to every entry under either result.`
            : "Neither outcome creates a points difference between entries here, and nobody has points left in later picks for either team."
            : `${own ? "You don’t" : `${person} doesn’t`} have points left to win from this matchup.`, };
      }
      case "unique_champion": return { headline: id === subject.entryId ? `${own ? "You’re" : `${person} is`} the only one with ${t} winning it all.` : `${t} is ${entry(id)}’s championship gamble.`,
        body: `A loss by ${t}${a.matchupConfirmed ? "" : " in this matchup, if they advance,"} would end ${entryPossessive(id)} title pick${risk ? ` and cost ${risk}` : ""}.` };
      case "personal_champion": return { headline: `${own ? "You’ve got" : `${person} has`} ${t} winning the whole thing.`, body: `${a.matchupConfirmed ? "A loss here" : "A loss here, if they advance,"} would end ${possessive} title pick${risk ? ` and cost ${risk}` : ""}.` };
      case "eliminated_interest": return { headline: `${own ? "You’re" : `${person} is`} out of points here. ${entry(id)} still has ${candidate.points} riding on ${t}.`, body: `A loss${a.matchupConfirmed ? "" : " here, if they advance,"} would cost ${entry(id)} ${risk}.` };
      case "shared_dependency": return { headline: `${own ? "You need" : `${person} needs`} ${t} here. ${entry(id)} has even more riding on them.`,
        body: `A loss would cost ${entry(id)} ${risk}.${a.exposure.find((row) => row.teamId === candidate.teamId)?.championEntries?.some((row) => row.entryId === id && row.alive) ? ` That includes ${entryPossessive(id)} championship pick.` : ""}${!a.matchupConfirmed ? ` These picks depend on ${t} reaching this game first.` : ""}` };
      case "elimination_threat": return { headline: `${t} losing would take several of ${entryPossessive(id)} picks with them.`, body: `That loss would cost ${entry(id)} ${risk}.${!a.matchupConfirmed ? ` That is conditional on ${t} reaching this matchup.` : ""}` };
      case "unique_pick": return { headline: `${entry(id)} ${id === subject.entryId && own ? "stand" : "stands"} alone on ${t}.`, body: `Nobody else picked them to win this game${a.matchupConfirmed ? "." : ", if they get here."}` };
      case "consensus": return { headline: `The whole Group is with ${t} on this one.`, body: !a.matchupConfirmed ? `Everyone picked ${t} at this round, if they get here.` : a.futureSplits.length ? `Their picks part ways in the ${round(a.futureSplits[0].roundKey)}.` : a.outcomes.some((row) => !row.sameImmediatePoints) ? "They agree on the winner, but that pick is worth different points in their entries." : "This game awards the same points to every entry under either result." };
      case "conflict": {
        const choices = a.exposure.filter((row) => (row.selectedCount ?? 0) > 0);
        return { headline: `${team(choices[0].teamId)} or ${team(choices[1].teamId)}: the Group is split.`, body: join(choices.map((row) => `${row.selectedCount} ${row.selectedCount === 1 ? "entry picked" : "entries picked"} ${team(row.teamId)}`)) + "." };
      }
      case "personal_path": {
        const p = a.personalPath!;
        return { headline: p.nextLoss?.nextRound ? `${t} is ${possessive} pick for this game, then ${team(p.nextLoss.pickedWinnerId)} takes over.`
          : p.futureWins.length ? `${who} ${own ? "need" : "needs"} ${t} to go farther.` : `${own ? "You’ve" : `${person} has`} picked ${t} here.`,
          body: p.futureWins.length ? `${own ? "You have" : `${person} has`} them through the ${round(p.lastSelectedWin!.roundKey)}${p.nextLoss ? `, then ${team(p.nextLoss.pickedWinnerId)} in the ${round(p.nextLoss.roundKey)}` : ""}. A loss here would cost ${possiblePoints(p.pointsAtRisk - p.additionalPoints, p.additionalPoints)}.` : `That pick is worth ${pointLabel(a.exposure.find((row) => row.teamId === p.teamId)?.immediatePointsIfWinner ?? 0)}.` };
      }
      default: return { headline: "Official result", body: "" };
    }
  };
  const official = Boolean(a.officialWinner);
  const phase = official ? "official" : typeof provider === "string" ? provider === "post" ? "provider_final" : provider === "in" ? "live" : "pregame"
    : provider?.status === "post" ? "provider_final" : provider?.status === "in" || data.game?.officialStatus === "in_progress" ? "live" : "pregame";
  const providerGame = typeof provider === "object" ? provider : null;
  const validScore = providerGame && a.matchupConfirmed && providerGame.awayTeam.id !== providerGame.homeTeam.id && [providerGame.awayTeam.id, providerGame.homeTeam.id].every((id) => a.participants.includes(id))
    && typeof providerGame.awayTeam.score === "number" && Number.isFinite(providerGame.awayTeam.score) && providerGame.awayTeam.score >= 0
    && typeof providerGame.homeTeam.score === "number" && Number.isFinite(providerGame.homeTeam.score) && providerGame.homeTeam.score >= 0;
  const margin = validScore ? Math.abs(providerGame!.awayTeam.score! - providerGame!.homeTeam.score!) : null;
  const scoreLeader = validScore && margin! > 0 ? providerGame!.awayTeam.score! > providerGame!.homeTeam.score! ? providerGame!.awayTeam.id : providerGame!.homeTeam.id : null;
  const reportedWinner = phase === "provider_final" && !validScore && providerGame?.completed && providerGame.winnerTeamId &&
    a.matchupConfirmed && a.participants.includes(providerGame.winnerTeamId) &&
    providerGame.awayTeam.id !== providerGame.homeTeam.id &&
    [providerGame.awayTeam.id, providerGame.homeTeam.id].every((id) => a.participants.includes(id))
    ? providerGame.winnerTeamId : null;
  const apparentWinner = scoreLeader ?? reportedWinner;
  const showOutcomes = a.matchupConfirmed && a.outcomes.length > 0;
  let main = describe(significance.primary);
  let supports = significance.supporting.map((candidate) => ({ ...describe(candidate), id: candidate.id }));
  const recap: string[] = [];
  let championship: { champion: string; runnerUp: string | null; score: string | null } | null = null;
  if (official) {
    const winner = a.officialWinner!;
    if (a.isChampionship) {
      main = { headline: `${team(winner)} won the national championship.`, body: personal.championPick === winner
        ? `${who} picked the champion and earned ${pointLabel(a.subject.gamePointsEarned)} in the championship.`
        : `${own ? "You had" : `${person} had`} ${personal.championPick ? team(personal.championPick) : "no team"} winning it all. The final added no points to ${possessive} bracket.` };
      const officialScore = data.game?.officialChampionshipScore;
      championship = { champion: team(winner), runnerUp: a.championship.runnerUp ? team(a.championship.runnerUp) : null,
        score: officialScore ? `${team(officialScore.awayTeamId)} ${officialScore.awayScore} – ${team(officialScore.homeTeamId)} ${officialScore.homeScore}` : null };
      if (allowGroup) {
        const correct = a.entryStates.filter((row) => row.championPick === winner);
        if (correct.length === 1) recap.push(`${entry(correct[0].entryId)} ${correct[0].isSubject && own ? "were" : "was"} the only entry to pick ${team(winner)} as champion.`);
        if (a.tournamentComplete && a.finalStandings) {
          const viewed = a.finalStandings.find((row) => row.isSubject)!;
          const awaitingScore = data.competitionScenarios?.awaitingChampionshipScore;
          recap.push(awaitingScore
            ? `${who} ${own ? "are" : "is"} ${viewed.tied ? "tied " : ""}#${viewed.rank} on bracket points with ${viewed.earned}.`
            : `${who} finished ${viewed.tied ? "tied " : ""}#${viewed.rank} with ${viewed.earned} points.`);
          if (viewed.tiebreakerDistance != null) recap.push(`${who} finished ${viewed.tiebreakerDistance} points from the official combined championship score on the tiebreaker.`);
          const leaders = a.finalStandings.filter((row) => row.rank === 1);
          if (awaitingScore) recap.push("The final combined championship score is needed to settle the tiebreaker.");
          else recap.push(`${join(leaders.map((row) => entry(row.entryId)))} ${leaders.length === 1 ? "finished first" : "shared first place"} with ${leaders[0].earned} points.`);
        }
      }
    } else {
      const lost = a.outcomes.find((outcome) => outcome.confirmed)!;
      const titleLosses = allowGroup ? a.exposure.find((row) => row.teamId === lost.loserTeamId)?.championEntries?.filter((row) => row.aliveBefore) ?? [] : [];
      main = { headline: titleLosses.length ? `${team(winner)} won. ${join(titleLosses.map((row) => entryPossessive(row.entryId)))} championship ${titleLosses.length === 1 ? "pick is" : "picks are"} out.` : `${team(winner)} won. ${who} earned ${pointLabel(a.subject.gamePointsEarned)}.`,
        body: "" };
      if (allowGroup) for (const rival of [...(lost.rivals ?? [])].filter((row) => row.futureCeilingLost > 0).sort((a, b) => b.futureCeilingLost - a.futureCeilingLost).slice(0, 2))
        recap.push(`${entry(rival.entryId)} lost ${rival.futureCeilingLost} possible points from later ${team(lost.loserTeamId)} picks.`);
      if (allowGroup) {
        const scorers = a.entryStates.filter((row) => row.gamePoints > 0);
        if (scorers.length) recap.push(`${join(scorers.slice(0, 4).map((row) => `${entry(row.entryId)} (${row.gamePoints})`))} earned points here.`);
        const winningExposure = a.exposure.find((row) => row.teamId === winner);
        const most = [...(winningExposure?.rivalExposure ?? [])].sort((a, b) => b.currentFuturePoints - a.currentFuturePoints)[0];
        if (most && most.currentFuturePoints > (winningExposure?.currentFuturePoints ?? 0)) recap.push(`${entry(most.entryId)} still has ${most.currentFuturePoints} points available from later ${team(winner)} wins.`);
      }
    }
    supports = [];
  } else if ((phase === "live" || phase === "provider_final") && apparentWinner) {
    const loser = a.participants.find((id) => id !== apparentWinner)!;
    const threatened = allowGroup ? a.exposure.find((row) => row.teamId === loser)?.championEntries?.filter((row) => row.alive) ?? []
      : personal.championPick === loser && personal.championStatus === "pending" ? [{ entryId: subject.entryId }] : [];
    const outcome = a.outcomes.find((row) => row.teamId === apparentWinner);
    const ifConfirmed = phase === "live" ? "If the lead holds" : "If the result is confirmed";
    if (threatened.length) {
      const names = join(threatened.map((row) => entryPossessive(row.entryId)));
      const single = threatened.length === 1;
      const risk = single ? pointsAtRisk(loser, threatened[0].entryId) : "";
      const title = `${names.charAt(0).toUpperCase()}${names.slice(1)} championship ${single ? "pick" : "picks"}`;
      main = {
        headline: `${title} ${single ? "is" : "are"} in trouble.`,
        body: `${ifConfirmed}, a loss by ${team(loser)} would end ${single ? "that pick" : "those picks"}${risk ? ` and cost ${risk}` : ""}.`,
      };
      supports = [];
    } else if (outcome?.subject.futureCeilingLost) {
      main = {
        headline: `${own ? "Your" : `${person}’s`} later ${team(loser)} picks are at risk.`,
        body: `${ifConfirmed}, this bracket would lose ${pointsAtRisk(loser, subject.entryId, outcome.subject.futureCeilingLost)}.`,
      };
      supports = [];
    } else if (outcome && !significance.lowImpact && a.subject.eligibleToScore && a.subject.pick) {
      main = {
        headline: outcome.subject.immediatePoints ? `${own ? "Your" : `${person}’s`} ${team(apparentWinner)} pick is on track.`
          : `${own ? "Your" : `${person}’s`} ${team(loser)} pick ${phase === "live" ? "needs a comeback" : "is set to miss"}.`,
        body: showOutcomes ? "" : `${ifConfirmed}, ${own ? "you" : person} would earn ${pointLabel(outcome.subject.immediatePoints)} in this game.`,
      };
      supports = [];
    }
  }
  return { significance, phase, main, supports, recap, championship,
    showOutcomes,
    highlightedTeamId: official ? a.officialWinner : phase === "live" || phase === "provider_final" ? apparentWinner : null,
    finalPosition: allowGroup && a.tournamentComplete ? a.finalStandings?.find((row) => row.isSubject) ?? null : null };
}
