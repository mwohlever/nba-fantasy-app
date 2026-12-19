import { implicationTeamName } from "./implicationCopy";
import type { ImplicationsResponse } from "./gameImplications.server";

export function competitionStory(data: ImplicationsResponse) {
  const { competitionScenarios: scenarios, subject, game, analysis } = data;
  if (data.poolState !== "available" || !data.contestLock?.locked || !scenarios || !subject || !analysis || !game ||
      scenarios.current.entries.length < 2) return null;
  const viewed = scenarios.current.entries.find((entry) => entry.entryId === subject.entryId);
  if (!viewed) return null;
  const own = subject.isAccountOwner;
  const subjectName = own ? "You" : subject.entrantName;
  const name = (id: number) => {
    if (id === subject.entryId && own) return "you";
    const entry = data.subjects.find((row) => row.entryId === id);
    if (!entry) return "another bracket";
    return data.subjects.some((row) => row.entrantId === entry.entrantId && row.entryId !== id)
      ? entry.label : entry.entrantName;
  };
  const team = (id: string) => implicationTeamName(data.teamNames, id);
  const current = viewed.clinchedOutright ? `${subjectName} ${own ? "have" : "has"} clinched first place.`
    : viewed.eliminated ? `${subjectName} ${own ? "are" : "is"} out of first-place contention.`
      : viewed.clinchedShareOnPoints ? `${subjectName} ${own ? "have" : "has"} secured at least a share of first on points.`
        : `${subjectName} can still finish first${viewed.onlyTieOnPoints ? " by tying on bracket points" : ""}.`;
  const tiebreaker = !viewed.clinchedOutright && viewed.clinchedOutrightWithRecordedScore ? "Recording a valid combined championship score would settle first in this bracket’s favor."
    : viewed.tiebreakerCanDecideFirst ? "The combined championship score can decide a tie for first."
    : viewed.onlyTieOnPoints && !viewed.eliminated && !viewed.canWinOutright ? "First place can only be shared." : null;
  const outcomes = scenarios.comparison?.outcomes ?? [];
  const selectedBranches = analysis.matchupConfirmed ? outcomes.filter((outcome) => analysis.participants.includes(outcome.teamId)) : [];
  const cards: Record<string, string> = {};
  let headline: string | null = null;
  for (const outcome of selectedBranches) {
    // A historical reconstruction is broader than the actual state at the time;
    // use it for comparisons, never to assert someone newly clinched or was eliminated.
    if (scenarios.historical) {
      const bracket = outcome.entries.find((entry) => entry.entryId === subject.entryId);
      if (bracket && outcome.teamId !== game.officialWinner) {
        cards[outcome.teamId] = bracket.canFinishFirst
          ? `${subjectName} could still have finished first with this result.`
          : "This result would have left no path to first.";
      }
      continue;
    }
    const row = outcome.entries.find((entry) => entry.entryId === subject.entryId);
    if (!row) continue;
    const rival = outcome.entries.find((entry) => entry.entryId !== subject.entryId && entry.newlyEliminated)
      ?? outcome.entries.find((entry) => entry.entryId !== subject.entryId && entry.newlyClinchedOutright);
    const rivalShare = outcome.entries.find((entry) => entry.entryId !== subject.entryId && entry.newlyClinchedShareOnPoints);
    if (row.newlyClinchedOutright) cards[outcome.teamId] = `${team(outcome.teamId)} winning would clinch first for ${name(row.entryId)}.`;
    else if (row.newlyEliminated) cards[outcome.teamId] = `${team(outcome.teamId)} winning would eliminate ${name(row.entryId)} from first-place contention.`;
    else if (row.requiresThisWinner) {
      headline = `${own ? "You need" : `${subjectName} needs`} ${team(outcome.teamId)} to stay in first-place contention.`;

    } else if (row.newlyLostOutright) cards[outcome.teamId] = `${subjectName} could still share first after this result.`;
    else if (row.newlyClinchedShareOnPoints) cards[outcome.teamId] = `${subjectName} would secure at least a share of first on points.`;
    else if (rival) cards[outcome.teamId] = rival.newlyEliminated ? `${team(outcome.teamId)} winning would eliminate ${name(rival.entryId)}.`
      : `${name(rival.entryId)} would clinch first with a win by ${team(outcome.teamId)}.`;
    else if (rivalShare) cards[outcome.teamId] = `${name(rivalShare.entryId)} would secure at least a share of first on points.`;
    if (!headline && row.newlyClinchedOutright) headline = `${subjectName} can clinch first in this game.`;
    const eliminated = outcome.entries.filter((entry) => entry.newlyEliminated);
    if (eliminated.length && !row.newlyClinchedOutright && !row.newlyClinchedShareOnPoints && !row.requiresThisWinner) {
      const target = row.newlyEliminated ? row : eliminated.find((entry) => entry.entryId !== subject.entryId);
      if (target && target.guaranteedAhead?.length) {
        const targetName = target.entryId === subject.entryId && own ? "you" : name(target.entryId);
        cards[outcome.teamId] = `${team(outcome.teamId)} winning would eliminate ${targetName}: ${name(target.guaranteedAhead[0])} would finish ahead in every remaining outcome.`;
      } else if (target && target.minimumPointsBehindFirst > 0) {
        cards[outcome.teamId] = `${team(outcome.teamId)} winning would eliminate ${name(target.entryId)}: even the best remaining finish would be ${target.minimumPointsBehindFirst} points behind first.`;
      }
    }
    if (!cards[outcome.teamId]) {
      const currentMatchups = scenarios.current.headToHead;
      const changedRival = outcome.headToHead.find((row) => {
        const before = currentMatchups.find((comparison) => comparison.entryId === row.entryId);
        return before?.canTrail && row.minMargin > 0;
      });
      if (changedRival) cards[outcome.teamId] = `${subjectName} would finish ahead of ${name(changedRival.entryId)} on points.`;
    }
    if (!headline && rival?.newlyEliminated) headline = `${team(outcome.teamId)} winning would eliminate ${name(rival.entryId)}.`;
  }
  if (game.officialWinner && !viewed.eliminated && !viewed.clinchedOutright &&
      analysis.entryStates[0]?.championStatus === "eliminated") {
    headline = `${own ? "Your" : `${subjectName}’s`} championship pick is gone, but first place is still possible.`;
  }
  const tiebreakerDecisive = !game.officialWinner && analysis.isChampionship && viewed.clinchedShareOnPoints &&
    !viewed.canWinOutrightOnPoints && viewed.tiebreakerCanDecideFirst;
  if (tiebreakerDecisive) {
    headline = "The championship score can decide first place.";
    for (const teamId of Object.keys(cards)) delete cards[teamId];
  }
  const range = viewed.bestRank === viewed.worstRank ? `#${viewed.bestRank}` : `#${viewed.bestRank}–#${viewed.worstRank}`;
  const example = Object.values(viewed.exampleFirstOnPoints ?? {});
  const examplePath = !viewed.clinchedShareOnPoints && !viewed.eliminated && example.length > 0 && example.length <= 3
    ? example.map((winner) => winner ? team(winner) : "").filter(Boolean).join(" → ") : null;
  for (const teamId of Object.keys(cards)) if (cards[teamId] === headline) delete cards[teamId];
  return { current, range, tiebreaker: tiebreakerDecisive ? null : tiebreaker, tiebreakerDecisive, headline, cards, examplePath, historical: scenarios.historical };
}
