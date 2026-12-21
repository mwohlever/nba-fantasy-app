import type { createAssistantTools, AssistantQuestion } from "./tools";
import type { PlacementFocus } from "./context";
import { probabilityChange, probabilityPercent } from "../probabilityPresentation";

type Tools = ReturnType<typeof createAssistantTools>;
type Result = ReturnType<Tools["run"]>;
type Data = Extract<Result, { status: "available" }>["data"];
type Outlook = Extract<Data, { bracket: unknown }>;
type PickData = Extract<Data, { games: unknown }>;
type GameData = Extract<Data, { conditional: unknown }>;
type Comparison = Extract<Data, { differingPicks: unknown }>;
type Movements = Extract<Data, { movers: unknown }>;
type Standings = Extract<Data, { rank: unknown }[]>;
type Rooting = Extract<Data, { estimatedSwing: unknown }[]>;
export type GameCondition = { gameId: string; winnerTeamId: string };
export type EvidenceFact = {
  condition?: GameCondition; requiredOutcome?: GameCondition;
  id: string; text: string; kind: "pick" | "score" | "exact" | "estimate" | "history" | "clarification" | "unavailable";
  link?: { ref: string; destination: "bracket" | "insights" | "game"; gameId?: string };
};
type FactDraft = Omit<EvidenceFact, "id">;
const percent = probabilityPercent;

const unavailableMessages: Record<string, string> = {
  pre_lock: "Group picks and competition estimates become available after the contest locks.",
  snapshot_pending: "The frozen brackets are still being prepared. Group insights will be available shortly.",
  exact_scenarios_unavailable: "Exact finishing scenarios aren't available for this competition right now.",
  history_unavailable: "There isn't a recorded probability history for this competition yet.",
  unknown_game: "I couldn't identify that game in this competition.",
  unknown_round: "I couldn't identify that round in this competition.",
  invalid_tool_arguments: "I couldn't resolve that request. Try specifying the game or bracket.",
};
const metricName = { first: "1st", top2: "Top 2", top3: "Top 3", firstOrShared: "1st" } as const;
function roundName(value: string) { return value.replaceAll("_", " "); }

export function evidenceFacts(tools: Tools, question: AssistantQuestion, result: Result, userQuestion = "", placement?: PlacementFocus & { condition?: GameCondition }): FactDraft[] {
  const facts: FactDraft[] = [];
  const requestedPlacement = /\b(?:top[ -]?3|third)\b/i.test(userQuestion) ? "top3" : /\b(?:top[ -]?2|second)\b/i.test(userQuestion) ? "top2" : null;
  const explicitExample = /\b(?:one (?:possible |example )?path|example (?:winning )?path|a possible path|one way to win|complete (?:remaining.game |winning )?path)\b/i.test(userQuestion);
  function add(kind: EvidenceFact["kind"], text: string, link?: EvidenceFact["link"], condition?: GameCondition, requiredOutcome?: GameCondition) {
    facts.push({ kind, text, ...(link ? { link } : {}), ...(condition ? { condition } : {}), ...(requiredOutcome ? { requiredOutcome } : {}) });
  }
  const school = (id: string | null | undefined) => id ? tools.teamName(id) : "no pick";
  const match = (gameId: string) => {
    const game = tools.games.find((row) => row.gameId === gameId);
    return game?.teams.every(Boolean) ? game.teams.map((team) => team!.name).join(" vs. ") : game ? roundName(game.round) : "the game";
  };
  const link = (ref: string, destination: "bracket" | "insights" | "game" = "insights", gameId?: string) => ({ ref, destination, gameId });
  function voice(ref: string) {
    const participant = tools.participants.find((row) => row.ref === ref);
    const own = Boolean(participant?.accountOwner && !participant.managed);
    const second = own && tools.participants.filter((row) => row.accountOwner && !row.managed).length === 1;
    const subject = second ? "you" : own ? `your Bracket ${participant!.bracketNumber}` : participant?.name ?? "that bracket";
    const name = own ? subject[0].toUpperCase() + subject.slice(1) : subject;
    return { subject, name, possessive: second ? "your" : `${subject}'s`, possessiveStart: second ? "Your" : `${name}'s`,
      has: second ? "have" : "has", is: second ? "are" : "is", needs: second ? "need" : "needs",
      earns: second ? "earn" : "earns", loses: second ? "lose" : "loses", second, followupPossessive: second ? "Your" : own ? "Its" : "Their",
      reason: (reason: string | null) => (reason ?? "").replace("this bracket", subject) };
  }
  function outlook(row: Outlook) {
    const ref = row.bracket.ref, v = voice(ref);
    if (row.mathematical) {
      const standing = row.mathematical;
      const status = standing.eliminated ? `${v.is} mathematically eliminated from 1st` : standing.clinchedOutright ? `${v.has} clinched 1st` :
        standing.clinchedShare ? `${v.has} clinched at least a share of 1st` : standing.onlyTieOnPoints && standing.canWinOutright && standing.tiebreakerCanDecideFirst ? "can win via the championship tiebreaker" : `${v.is} still in contention for 1st`;
      add("exact", `${v.name} ${status}. ${v.reason(standing.reason)}`.trim().replace("You are", "You're"), link(ref));
      if (standing.necessaryReason) {
        const required = Object.entries(standing.necessaryWinners ?? {});
        add("exact", `${v.name} ${v.needs} ${standing.necessaryReason.replace(/^Needs /, "")}`, link(ref), undefined,
          required.length === 1 ? { gameId: required[0][0], winnerTeamId: required[0][1] } : undefined);
      }

    } else add("unavailable", `Exact finishing scenarios for ${v.subject} aren't available right now.`);
    add("score", `${v.name} ${v.has} ${row.pointsEarned} points, with another ${row.remainingPoints} still available.`, link(ref));
    add("score", `${v.possessiveStart} maximum possible score is ${row.maximumPossible}.`, link(ref));
    add("pick", row.championPick ? `${v.possessiveStart} championship pick is ${school(row.championPick)}.` : `${v.name} ${v.has} no championship pick.`, link(ref, "bracket"));
    if (row.mathematical) add("exact", `${v.possessiveStart} best possible points-based rank is ${row.mathematical.bestRank}.`, link(ref));
    if (row.estimated) {
      for (const key of ["first", "top2", "top3"] as const) {
        const chance = row.estimated[key];
        if (chance !== null) add("estimate", `${v.possessiveStart} estimated chance of ${metricName[key]} is ${percent(chance)}.`, link(ref));
        else add("unavailable", `The ${metricName[key]} estimate for ${v.subject} is unavailable.`);
      }
      add("estimate", `${v.possessiveStart} estimated sole-winner chance is ${percent(row.estimated.soleWinner)}, and shared 1st chance is ${percent(row.estimated.sharedFirst)}.`, link(ref));
    } else add("unavailable", `Winning probabilities for ${v.subject} aren't available right now.`);
    if (row.frozenPrediction !== null) add("score", `${v.possessiveStart} frozen championship combined-score prediction is ${row.frozenPrediction}.`, link(ref, "bracket"));
    if (row.championshipTiebreaker) add("exact", `If bracket points are tied, the closest frozen prediction of the combined championship score wins. Equally close predictions share a rank, and valid predictions beat missing predictions.${result.evidence.officialChampionshipTotal === null ? " The official championship total is not available yet." : ` The official combined score is ${result.evidence.officialChampionshipTotal}.`}`);
  }

  function emitRooting(rows: Rooting) {
    const ranked = requestedPlacement ? [...rows].sort((a,b) =>
      ((b[requestedPlacement === "top2" ? "top2Swing" : "top3Swing"]?.swing ?? 0) - (a[requestedPlacement === "top2" ? "top2Swing" : "top3Swing"]?.swing ?? 0))) : rows;
    const start = facts.length;
    for (const row of ranked) {
      const swing = requestedPlacement === "top2" ? row.top2Swing : requestedPlacement === "top3" ? row.top3Swing : row.estimatedSwing;
      const v = voice(row.subject.ref), destination = link(row.subject.ref, "game", row.gameId);
      const game = tools.games.find((game) => game.gameId === row.gameId);
      if (!game || game.status === "final") continue;
      if (!requestedPlacement) {
        for (const team of row.necessaryOutcomes.filter((team) => !facts.some((fact) => fact.requiredOutcome?.gameId === row.gameId && fact.requiredOutcome.winnerTeamId === team))) add("exact", `${v.name} ${v.needs} ${school(team)} to win to stay in contention for 1st.`, destination,
          undefined, {gameId: row.gameId, winnerTeamId: team});
        for (const team of row.clinchingOutcomes) add("exact", `${school(team)} winning ${match(row.gameId)} would clinch 1st for ${v.subject}.`, destination);
      }
      if (swing && swing.swing >= 0.0001) {
        const necessary = !requestedPlacement && row.necessaryOutcomes.includes(swing.better.teamId);
        add("estimate", `${necessary ? `If ${school(swing.better.teamId)} wins,` : v.second ? `Root for ${school(swing.better.teamId)}.` : `${v.name} benefits more from a ${school(swing.better.teamId)} win.`} ${necessary ? v.possessive : v.followupPossessive} estimated chance of ${metricName[swing.metric]} would be ${percent(swing.better.chance)}, compared with ${percent(swing.worse.chance)} if ${school(swing.worse.teamId)} wins.${row.originalPick && row.originalPick !== swing.better.teamId ? ` ${v.followupPossessive} original pick was ${school(row.originalPick)}.` : ""}`, destination);
      } else if (!requestedPlacement && row.mathematicalPreferredTeam && !row.necessaryOutcomes.includes(row.mathematicalPreferredTeam)) {
        add("exact", `${school(row.mathematicalPreferredTeam)} is the better points-based competition outcome for ${v.subject} in ${match(row.gameId)}.`, destination);
      }
      if (!requestedPlacement && row.rivalImpact && (swing?.metric === "firstOrShared" || row.necessaryOutcomes.length > 0)) {
        const rival = voice(`entry:${row.rivalImpact.entryId}`);
        add("estimate", `A ${school(row.rivalImpact.unfavorableTeam)} win would give ${rival.subject} an estimated ${percent(row.rivalImpact.unfavorableChance)} chance of 1st, compared with ${percent(row.rivalImpact.favorableChance)} if ${school(row.rivalImpact.favorableTeam)} wins.`, destination);
      }
      if (!requestedPlacement && row.unfavorableElimination) add("exact", `If ${school(row.unfavorableElimination.teamId)} wins, ${v.subject} ${v.is} eliminated from 1st. ${v.reason(row.unfavorableElimination.reason)}`.trim(), destination);
      if (!requestedPlacement && !swing && row.futurePointsAtRisk) add("score", `${v.name} ${v.has} up to ${row.futurePointsAtRisk} future points at stake in ${match(row.gameId)}.`, destination);
    }
    if (facts.length === start && requestedPlacement) {
      const steady = ranked.find((row) => {
        const swing = requestedPlacement === "top2" ? row.top2Swing : row.top3Swing;
        return swing && swing.swing < 0.0001;
      });
      const steadySwing = steady && (requestedPlacement === "top2" ? steady.top2Swing : steady.top3Swing);
      if (steady && steadySwing) {
        const v = voice(steady.subject.ref);
        add("estimate", `Either winner in ${match(steady.gameId)} would leave ${v.possessive} estimated chance of ${metricName[requestedPlacement]} at ${percent(steadySwing.better.chance)}.`, link(steady.subject.ref, "game", steady.gameId));
      }
    }
    if (facts.length === start) add("unavailable", requestedPlacement ? `No differing ${metricName[requestedPlacement]} estimates are available for the currently determined remaining matchups.` : "There are no significant rooting interests among the currently determined upcoming matchups.");
  }

  if (result.status === "unavailable") return [{ kind: "unavailable", text: unavailableMessages[result.reason] ?? "That analysis isn't available right now." }];
  if (result.status === "clarification_required") {
    const options = result.kind === "participant" ? tools.participants.filter((p) => result.options.some((option) => (option as { ref?: string }).ref === p.ref)).map((p) => p.name)
      : result.kind === "team" ? result.options.map((option) => tools.teamName((option as { providerTeamId: string }).providerTeamId))
      : tools.games.filter((game) => game.teams.every(Boolean)).map((game) => match(game.gameId));
    return [{ kind: "clarification", text: options.length ? `Which ${result.kind} did you mean? ${options.slice(0, 12).join(", ")}.` : `I couldn't identify an accessible ${result.kind}. Could you clarify?` }];
  }
  const data = result.data;
  if (placement && (question.tool === "bracket_outlook" || question.tool === "game_implications")) {
    const game = question.tool === "game_implications" ? data as GameData : null;
    const row = game ? game.current : data as Outlook;
    const v = voice(row.bracket.ref);
    const label = placement.metric === "first" ? "1st" : `finishing in the ${metricName[placement.metric]}`;
    const baseline = row.estimated?.[placement.metric];
    const branch = game && placement.condition ? game.conditional.find(item => item.teamId === placement.condition?.winnerTeamId) : null;
    const conditional = branch?.estimated?.find(entry => `entry:${entry.entryId}` === row.bracket.ref)?.[placement.metric];
    const destination = link(row.bracket.ref, game ? "game" : "insights", game?.gameId);
    if (typeof baseline !== "number" || game && typeof conditional !== "number") {
      add("unavailable", `The estimated chance of ${label} for ${v.subject} is unavailable right now.`, destination, placement.condition);
    } else if (game && branch && typeof conditional === "number") {
      const losingTeam = tools.games.find(item => item.gameId === game.gameId)?.teams.find(team => team?.id !== branch.teamId);
      const scenario = losingTeam && placement.teamId === losingTeam.id
        ? `${school(losingTeam.id)} loses to ${branch.team}` : `${branch.team} wins${losingTeam ? ` against ${school(losingTeam.id)}` : ""}`;
      const change = percent(baseline) === percent(conditional) ? `would remain about ${percent(conditional)}`
        : `would ${conditional > baseline ? "rise" : "drop"} from ${percent(baseline)} to ${percent(conditional)}`;
      add("estimate", `If ${scenario}, ${v.possessive} estimated chance of ${label} ${change}.`, destination, placement.condition);
    } else if (!game) {
      add("estimate", `${v.possessiveStart} estimated chance of ${label} is ${percent(baseline)}.`, destination);
    }
    return facts;
  }
  switch (question.tool) {
    case "find_picks": {
      for (const game of (data as PickData).games) {
        const grouped = new Map<string, typeof game.picks>();
        for (const pick of game.picks) grouped.set(pick.team, [...(grouped.get(pick.team) ?? []), pick]);
        const scope = result.evidence.scope === "authorized_personal" ? " among your authorized brackets" : "";
        if (!grouped.size) add("pick", `No matching picks${scope} for ${(data as PickData).team ?? "the teams"} in ${match(game.gameId)}.`);
        for (const [team, picks] of grouped) {
          const labels = picks.map((p) => voice(p.bracket.ref).subject);
          add("pick", `${labels.length} bracket${labels.length === 1 ? "" : "s"}${scope} picked ${team}${(data as PickData).games.length > 1 ? ` in ${match(game.gameId)}` : ""}: ${labels.join(", ")}.`);
          for (const pick of picks.filter((pick) => voice(pick.bracket.ref).second)) {
            add("pick", `You picked ${team} in ${match(game.gameId)}.`, link(pick.bracket.ref, "game", game.gameId));
          }
          // The original predicted opponent may differ from the now confirmed opponent.
          const different = picks.filter((pick) => game.officialMatchup.every(Boolean) && pick.predictedMatchup.every(Boolean) &&
            pick.predictedMatchup.some((opponent) => !game.officialMatchup.includes(opponent)));
          if (different.length) for (const pick of different) add("pick", `${voice(pick.bracket.ref).name} originally predicted ${pick.predictedMatchup.join(" vs. ")}.`, link(pick.bracket.ref, "bracket"));
        }
      }
      break;
    }
    case "bracket_outlook":
      outlook(data as Outlook);
      break;
    case "paths_to_finish": {
      const row = data as Outlook & { rootingInterests: Rooting; remainingGameCount: number };
      const ref = row.bracket.ref, v = voice(ref), standing = row.mathematical;
      if (!requestedPlacement && standing) {
        if (standing.eliminated) add("exact", `${v.name} ${v.is} mathematically eliminated from 1st. ${v.reason(standing.reason)}`, link(ref));
        else if (!standing.clinchedShare) {
          const requirements = Object.entries(standing.necessaryRemainingWinners ?? {}).filter(([id]) => tools.games.some((game) => game.gameId === id && game.status !== "final"));
          for (const [gameId, team] of requirements) {
            const game = tools.games.find((g) => g.gameId === gameId)!;
            add("exact", `${v.name} ${v.needs} ${school(team)} to win the ${roundName(game.round)} game to stay in contention for 1st.`, link(ref, "game", gameId), undefined, {gameId,winnerTeamId:team});
          }
          if (!requirements.length) add("exact", `${v.name} ${v.is} still in contention for 1st. No single remaining game winner is required in every possible first-place path.`, link(ref));
        } else add("exact", `${v.name} ${v.has} clinched ${standing.clinchedOutright ? "1st" : "at least a share of 1st"}.`, link(ref));
        if (standing.onlyTieOnPoints && !standing.canWinOutright && !standing.eliminated) add("exact", `${v.name} can reach a shared 1st. A sole first-place finish is mathematically unavailable.`, link(ref));
        if (standing.onlyTieOnPoints && standing.canWinOutright && standing.tiebreakerCanDecideFirst) add("exact", `${v.name} can win via the championship tiebreaker. ${v.reason(standing.reason)}`, link(ref));
      }
      const chance = row.estimated?.[requestedPlacement ?? "first"];
      if (typeof chance === "number" && !explicitExample) add("estimate", `${v.possessiveStart} estimated chance of ${metricName[requestedPlacement ?? "first"]} is ${percent(chance)}.`, link(ref));
      if (row.remainingGameCount > 0) emitRooting(row.rootingInterests);
      if (requestedPlacement) add("unavailable", "Exact finishing paths for Top 2 and Top 3 haven't been calculated. The conditional placement estimates describe helpful outcomes.");
      if (explicitExample && !requestedPlacement && standing?.exampleFirstFinish && !standing.eliminated) {
        const witness = standing.exampleFirstFinish;
        const remaining = Object.entries(witness.winners).filter(([id]) => tools.games.some((game) => game.gameId === id && game.status !== "final"));
        const winners = remaining.map(([id, team]) => `• ${school(team)} to win the ${roundName(tools.games.find((game) => game.gameId === id)!.round)} game`);
        if (winners.length) add("exact", `One possible remaining-game path for ${v.subject} to ${witness.soleWinnerPossible ? "finish alone in 1st" : "share 1st"} (one legal example):\n${winners.join("\n")}${witness.requiresFavorableTiebreaker ? "\nThis path also requires a favorable championship score tiebreaker." : witness.scoreCanChangeSoleWinner ? "\nThis path secures at least a share of 1st. The championship score tiebreaker determines whether you finish alone in 1st." : witness.tiedOnPoints && !witness.soleWinnerPossible ? "\nOn this path, 1st place would be shared." : ""}`, link(ref));
      }
      break;
    }
    case "competition_standings": {
      const rows = data as Standings;
      if (!rows.length) add("unavailable", "There are no eligible frozen entries yet.");
      else add("score", `Current standings: ${rows.map((row) => `#${row.rank} ${voice(row.bracket.ref).name} (${row.pointsEarned} pts)`).join(", ")}.`);
      const alive = rows.filter((row) => row.mathematical?.canFinishFirst);
      const eliminated = rows.filter((row) => row.mathematical?.eliminated);
      if (rows.every((row) => row.mathematical)) {
        add("exact", `${alive.length} bracket${alive.length === 1 ? "" : "s"} can still finish 1st${alive.length ? `: ${alive.map((row) => voice(row.bracket.ref).subject).join(", ")}` : ""}.`);
        if (eliminated.length) add("exact", `${eliminated.length} eliminated from 1st: ${eliminated.map((row) => voice(row.bracket.ref).subject).join(", ")}.`);
      }
      for (const row of rows) {
        if (row.estimated) add("estimate", `${voice(row.bracket.ref).name}: estimated chance of 1st ${percent(row.estimated.first)}${row.estimated.top2 === null ? "" : `, Top 2 ${percent(row.estimated.top2)}`}${row.estimated.top3 === null ? "" : `, Top 3 ${percent(row.estimated.top3)}`}.`, link(row.bracket.ref));
        if (row.mathematical?.reason) add("exact", `${voice(row.bracket.ref).name}: ${row.mathematical.reason}`, link(row.bracket.ref));
      }
      break;
    }
    case "compare_brackets": {
      const comparison = data as Comparison;
      const a = voice(comparison.left.bracket.ref), b = voice(comparison.right.bracket.ref);
      const head = comparison.finalPointsHeadToHead;
      let marginDetail: string | undefined;
      if (head) {
        const outcome = head.canLead
          ? head.canTrail || head.canTie ? `${a.name} can still finish ahead of ${b.subject} on bracket points, but it isn't guaranteed.` : `${a.name} will finish ahead of ${b.subject} on bracket points in every legal remaining outcome.`
          : head.canTie ? `${a.name} can at best tie ${b.subject} on bracket points${comparison.left.championshipTiebreaker && comparison.right.championshipTiebreaker ? "; the championship tiebreaker may matter" : ""}.` : `${a.name} cannot finish ahead of or tie ${b.subject} on bracket points.`;
        const details = /\b(?:margin|range|by how much|how many points|point difference)\b/i.test(userQuestion) || !userQuestion;
        const margin = `${a.possessiveStart} final points margin can range from ${head.minMargin} to ${head.maxMargin}. ${head.canTie ? "A points tie is possible." : "A points tie is impossible."}`;
        add("exact", outcome + (details ? ` ${margin}` : ""));
        if (!details) marginDetail = `${outcome} ${margin}`;
      }
      // Lead with actionable opposed picks in remaining, determined matchups.
      const opposed = comparison.differingPicks.filter(row => {
        const game = tools.games.find(item => item.gameId === row.gameId);
        return game && game.status !== "final" && row.leftPick && row.rightPick &&
          game.teams.every(Boolean) && game.teams.some(team => team?.id === row.leftPick) && game.teams.some(team => team?.id === row.rightPick);
      });
      for (const row of opposed) {
        add("pick", `In ${match(row.gameId)}, ${a.subject} picked ${school(row.leftPick)} and ${b.subject} picked ${school(row.rightPick)}. A ${school(row.leftPick)} win would be a correct pick for ${a.subject} and a missed pick for ${b.subject}.`, link(comparison.left.bracket.ref, "game", row.gameId));
      }
      add("pick", `${a.name} and ${b.subject} agree on ${comparison.matchingSelections} picks and differ on ${comparison.differingPicks.length}${comparison.bothUnmade ? `. Both left ${comparison.bothUnmade} unmade` : ""}.`);
      for (const row of comparison.differingPicks.filter(row => !opposed.includes(row))) add("pick", `${roundName(row.round)}: ${a.subject} picked ${school(row.leftPick)}, while ${b.subject} picked ${school(row.rightPick)}.`, link(comparison.left.bracket.ref, "game", row.gameId));
      if (marginDetail) add("exact", marginDetail);
      add("unavailable", "Whether both brackets can share 1st after the championship tiebreaker has not been calculated.");
      if (comparison.left.frozenPrediction !== null || comparison.right.frozenPrediction !== null) add("score", `Championship predictions: ${a.subject} ${comparison.left.frozenPrediction ?? "none"}, ${b.subject} ${comparison.right.frozenPrediction ?? "none"}.`);
      break;
    }
    case "game_implications": {
      const game = data as GameData;
      const ref = game.subject.ref, v = voice(ref);
      add("pick", `${v.name} originally picked ${school(game.scoring.subject.pick)} in ${match(game.gameId)}.`, link(ref, "game", game.gameId));
      if (game.officialWinner) add("score", `${school(game.officialWinner)} won officially. ${v.name} earned ${game.scoring.subject.gamePointsEarned} points.`, link(ref, "game", game.gameId));
      else {
        if (game.gameStatus === "in_progress") add("score", `${match(game.gameId)} is live. The estimates below are conditional on the winner, using pregame ratings.`);
        for (const outcome of game.scoring.outcomes) add("score", `If ${school(outcome.teamId)} wins, ${v.subject} ${v.earns} ${outcome.subject.immediatePoints} points${outcome.subject.futureCeilingLost > 0 ? ` and ${v.loses} ${outcome.subject.futureCeilingLost} future points` : ""}.`, link(ref, "game", game.gameId), {gameId: game.gameId, winnerTeamId: outcome.teamId});
      }
      if (!game.officialWinner && game.conditional.length === 2 && game.current.estimated) {
        const selectedMetric = game.current.mathematical?.eliminated
          ? game.current.estimated.top2 && game.current.estimated.top2 > 0 ? "top2" : "top3" : "first";
        const baseline = game.current.estimated[selectedMetric];
        const branches = game.conditional.map((branch) => ({
          team: branch.team, chance: branch.estimated?.find((row) => `entry:${row.entryId}` === ref)?.[selectedMetric],
        }));
        if (baseline !== null && branches.every((branch) => typeof branch.chance === "number")) {
          const preferred = [...branches].sort((a,b) => b.chance!-a.chance!)[0];
          const difference = Math.abs(branches[0].chance!-branches[1].chance!);
          add("estimate", `${difference >= .001 ? `${preferred.team} is the better result for ${v.subject}. ${v.possessiveStart}` : `${v.possessiveStart}`} estimated chance of ${metricName[selectedMetric]} is ${percent(baseline)} now.\n${branches.map((branch) => `${branch.team} wins: ${percent(branch.chance!)} (${probabilityChange(branch.chance! - baseline)}).`).join("\n")}`, link(ref, "game", game.gameId));
        }
      }
      if (game.current.estimated) add("estimate", `${v.possessiveStart} current estimated chance of 1st is ${percent(game.current.estimated.first)}${game.current.estimated.top2 === null ? "" : `, Top 2 ${percent(game.current.estimated.top2)}`}${game.current.estimated.top3 === null ? "" : `, Top 3 ${percent(game.current.estimated.top3)}`}.`, link(ref));
      for (const branch of game.conditional) {
        const condition = { gameId: game.gameId, winnerTeamId: branch.teamId };
        const selectedEstimate = branch.estimated?.find((row) => `entry:${row.entryId}` === ref);
        for (const metric of ["first", "top2", "top3"] as const) {
          const chance = selectedEstimate?.[metric];
          if (typeof chance === "number") add("estimate", `If ${branch.team} wins, ${v.possessive} estimated chance of ${metricName[metric]} is ${percent(chance)}.`, link(ref, "game", game.gameId), condition);
          else add("unavailable", `The estimated chance of ${metricName[metric]} for ${v.subject} if ${branch.team} wins is unavailable.`, link(ref, "game", game.gameId), condition);
        }
        const selected = branch.mathematical.find((row) => `entry:${row.entryId}` === ref);
        if (selected?.newlyEliminated) add("exact", `If ${branch.team} wins, ${v.subject} ${v.is} eliminated from 1st. ${v.reason(selected.reason)}`, link(ref, "game", game.gameId), condition);
        else if (selected?.requiresThisWinner) add("exact", `${v.name} ${v.needs} ${branch.team} to win to stay in contention for 1st.`, link(ref, "game", game.gameId), condition);
        else if (selected?.newlyClinchedOutright) add("exact", `${branch.team} winning would clinch 1st for ${v.subject}.`, link(ref, "game", game.gameId), condition);
        const estimates = branch.estimated ?? [];
        const changes = estimates.flatMap((row) => {
          const before = game.currentGroupEstimates?.find((prior) => prior.entryId === row.entryId);
          return before && typeof row.first === "number" && typeof before.first === "number" ? [{ row, delta: row.first - before.first }] : [];
        }).sort((a,b) => b.delta-a.delta);
        const biggest = changes[0];
        const subjectPick = game.scoring.entryStates.find((entry) => `entry:${entry.entryId}` === ref)?.gamePick;
        const rivalPick = biggest && game.scoring.entryStates.find((entry) => entry.entryId === biggest.row.entryId)?.gamePick;
        if (biggest && biggest.delta > 0 && selected?.newlyEliminated && subjectPick && rivalPick === branch.teamId && subjectPick !== rivalPick) {
          const rival = voice(`entry:${biggest.row.entryId}`);
          add("estimate", `${v.name} and ${rival.subject} have opposing picks in ${match(game.gameId)}. A ${branch.team} win would eliminate ${v.subject} from 1st and give ${rival.subject} the biggest estimated gain in the Group.`, link(ref, "game", game.gameId), condition);
        }
        if (biggest && biggest.delta > 0) {
          const tied = changes.filter((change) => Math.abs(change.delta-biggest.delta) < 1e-9);
          add("estimate", `If ${branch.team} wins, the biggest gain in estimated chance of 1st is ${(biggest.delta*100).toFixed(1)} percentage points for ${tied.map((change) => voice(`entry:${change.row.entryId}`).subject).join(", ")}${tied.length === 1 && typeof biggest.row.first === "number" ? `, to ${percent(biggest.row.first)}` : ""}.`,
            tied.length === 1 ? link(`entry:${biggest.row.entryId}`, "game", game.gameId) : undefined, condition);
        }
        const pickers = new Set(game.scoring.entryStates.filter((entry) => entry.gamePick === branch.teamId).map((entry) => entry.entryId));
        const pickerChanges = changes.filter((change) => pickers.has(change.row.entryId));
        const mostHelpedPicker = pickerChanges[0];
        if (mostHelpedPicker && mostHelpedPicker.delta > 0) {
          const tied = pickerChanges.filter((change) => Math.abs(change.delta-mostHelpedPicker.delta) < 1e-9);
          add("estimate", `Among the brackets that picked ${branch.team}, ${tied.map((change) => voice(`entry:${change.row.entryId}`).subject).join(", ")} would gain the most from a win: ${(mostHelpedPicker.delta*100).toFixed(1)} percentage points in estimated chance of 1st${tied.length === 1 && typeof mostHelpedPicker.row.first === "number" ? `, to ${percent(mostHelpedPicker.row.first)}` : ""}.`, tied.length === 1 ? link(`entry:${mostHelpedPicker.row.entryId}`, "game", game.gameId) : undefined, condition);
        }
        for (const row of estimates) {
          const rowRef = `entry:${row.entryId}`;
          const baseline = game.currentGroupEstimates?.find((prior) => prior.entryId === row.entryId);
          const change = baseline && typeof baseline.first === "number" && typeof row.first === "number" ? ` (${probabilityChange(row.first-baseline.first)} vs. current)` : "";
          add("estimate", `If ${branch.team} wins, ${voice(rowRef).possessive} estimated chance of 1st is ${row.first === null || row.first === undefined ? "unavailable" : percent(row.first)}${change}${row.top2 == null ? "" : `, Top 2 ${percent(row.top2)}`}${row.top3 == null ? "" : `, Top 3 ${percent(row.top3)}`}.`, link(rowRef, "game", game.gameId), condition);
        }
      }
      if (!game.officialWinner && !game.conditional.length) add("unavailable", "Exact conditional competition outcomes aren't available for this game right now.");
      if (!game.current.estimated) add("unavailable", "Conditional winning probabilities are unavailable right now.");
      if (game.current.mathematical?.eliminated) add("exact", `${v.name} ${v.is} already mathematically eliminated from 1st. ${v.reason(game.current.mathematical.reason)}`, link(ref));
      break;
    }
    case "rooting_interests": {
      emitRooting(data as Rooting);
      break;
    }
    case "probability_movements": {
      const movement = data as Movements;
      if (!movement.comparable) add("unavailable", "The latest history snapshots don't have comparable model and rating inputs.");
      else {
        const reconstructed = [movement.previous?.provenance, movement.current?.provenance].includes("reconstructed");
        const before = movement.previous?.resultState ?? {}, after = movement.current?.resultState ?? {};
        const changed = Object.keys(after).filter((game) => JSON.stringify(before[game]) !== JSON.stringify(after[game]));
        const singleResult = changed.length === 1 && !before[changed[0]] && !Object.keys(before).some((game) => !after[game]);
        const event = singleResult ? ` after ${school(after[changed[0]].winner)} won` : " between the latest comparable snapshots";
        const picks = singleResult ? tools.run({ tool: "find_picks", game: changed[0] }) : null;
        const originalPicks = picks?.status === "available" ? (picks.data as PickData).games[0]?.picks ?? [] : [];
        for (const row of movement.movers) {
          if (Math.abs(row.delta) < 0.0001) continue;
          const ref = `entry:${row.entryId}`, v = voice(ref);
          const original = originalPicks.find((pick) => pick.bracket.ref === ref);
          const context = original ? ` ${v.name} had picked ${original.team}${original.teamId === after[changed[0]].winner ? ", which was the correct pick" : ""}.` : "";
          add("history", `${v.possessiveStart} estimated chance of 1st ${row.delta < 0 ? "fell" : "rose"} from ${percent(row.previous)} to ${percent(row.current)}${event}${reconstructed ? " (includes reconstructed estimates)" : ""}.${context}`, link(ref));
        }
        if (!facts.length) add("history", "No meaningful change in estimated first-place chances between the latest comparable snapshots.");
      }
      break;
    }
  }
  if (!facts.length) add("unavailable", "I couldn't find relevant evidence for that question.");
  if (explicitExample) facts.sort((a,b) => Number(b.text.startsWith("One possible remaining-game path")) - Number(a.text.startsWith("One possible remaining-game path")));
  return facts;
}
