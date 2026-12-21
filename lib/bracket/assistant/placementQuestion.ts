import type { ConversationTurn, PlacementFocus } from "./context";
import type { GameCondition } from "./evidence";
import type { createAssistantTools } from "./tools";

type Tools = ReturnType<typeof createAssistantTools>;
type PlacementRequest = PlacementFocus & { condition?: GameCondition; teamId?: string };
type Resolution = { request: PlacementRequest } | { clarification: string };

const metricPattern = /\b(top\s*-?\s*[23]|1st|first|2nd|second|3rd|third)\b/gi;
function metric(value: string): PlacementFocus["metric"] | undefined {
  const matches = [...value.matchAll(metricPattern)].map(([label]) =>
    /3|third/i.test(label) ? "top3" as const : /2|second/i.test(label) ? "top2" as const : "first" as const);
  return [...new Set(matches)].length === 1 ? matches[0] : undefined;
}
const clean = (value: string) => value.trim().replace(/[?!.,\s]+$/g, "").replaceAll("’", "'");
const clarify = (clarification: string): Resolution => ({ clarification });

/** Recognize explicit probability questions and short follow-ups. Interpretation
 * of more open-ended strategy questions stays with the conversational model. */
export function resolvePlacementQuestion(tools: Tools, question: string, prior: ConversationTurn[], currentGame?: string): Resolution | null {
  let text = clean(question);
  const latest = prior.at(-1);
  if (/^(?:you can (?:figure|work) that out|(?:please )?try again)$/i.test(text) && latest && !latest.reply) {
    text = clean(latest.question);
    prior = prior.slice(0, -1);
  }
  const lastTopic = prior.findLast(turn => !turn.conversational && turn.reply);
  const anchor = lastTopic?.placement ? lastTopic : undefined;
  const hypothesis = lastTopic?.hypothesis || lastTopic?.requiredOutcome ? lastTopic : undefined;
  let main = text;
  let hypothetical: string | undefined;
  const leading = /^(?:if|assuming) (.+?),\s*(.+)$/i.exec(text) ??
    /^(?:if|assuming) (.+?)\s+((?:what(?:'s| is| are)|how likely)\b.+)$/i.exec(text);
  const trailing = /^(.*?)\s+(?:if|assuming)\s+(.+)$/i.exec(text);
  const implied = /^what (?:would|will) (.+?) (winning|losing) (?:mean|do) (?:for|to) (.+)$/i.exec(text);
  if (anchor && /^what if\s+/i.test(text)) { hypothetical = text.replace(/^what if\s+/i, ""); main = ""; }
  else if (implied) { hypothetical = `${implied[1]} ${implied[2].toLowerCase() === "winning" ? "wins" : "loses"}`; main = implied[3]; }
  else if (leading) [, hypothetical, main] = leading;
  else if (trailing) [, main, hypothetical] = trailing;

  const requested = metric(main);
  const hasProbability = /\b(?:chances?|odds|probabilit(?:y|ies)|likelihood|how likely)\b/i.test(main);
  const about = /^(?:and\s+)?what about\s+(.+)$/i.exec(main)?.[1];
  const abbreviated = /^(?:(?:and|then)\s+)?(?:the\s+)?(?:top\s*-?\s*[23]|1st|first|2nd|second|3rd|third)$/i.test(main);
  const followup = Boolean((anchor || hypothesis && requested) && (about || abbreviated || !main && hypothetical));
  if (hasProbability && [...main.matchAll(metricPattern)].length && !requested) return clarify("Which finishing position should I estimate: 1st, Top 2 or Top 3?");
  if (!(hasProbability && requested) && !followup) return null;
  if (!hypothetical && /\b(?:if|unless|assuming|provided|loses?|losing|beats?|beating)\b/i.test(main)) return clarify("Which specific game outcome should I use for the estimate?");
  // A probability of missing a position or a head-to-head comparison is a
  // different question from the cumulative finishing metric.
  if (/\b(?:not|outside|miss(?:ing)?|fail(?:ing)?|without|versus|vs|against)\b/i.test(main)) return null;
  if (hasProbability && /\b(?:who|which|compare|most likely|benefits most)\b/i.test(main)) return null;
  const selectedMetric = requested ?? anchor?.placement?.metric;
  if (!selectedMetric) return null;

  const possessive = /^(?:what(?:'s| is| are| about)\s+)?(.+?)'s\s+(?:estimated\s+)?(?:(?:top\s*-?\s*[23]|1st|first|2nd|second|3rd|third)\s+)?(?:chances?|odds|probabilit(?:y|ies)|likelihood)\b/i.exec(main)?.[1];
  const other = /\b(?:chances?|odds|probabilit(?:y|ies))\s+for\s+(.+?)(?:\s+(?:of|to|finishing|finish|in the)\b|$)/i.exec(main)?.[1];
  const subjectInOutcome = /\b(?:that|of)\s+(.+?)\s+(?:will\s+)?(?:finishes?|finishing|comes?\s+in|coming\s+in|places?|placing|wins?|winning)\b/i.exec(main)?.[1];
  const aboutParticipant = about && !metric(about) ? about : undefined;
  const personal = /\b(?:my|me|i)\b/i.test(main) || /^but still\b/i.test(main);
  const viewed = /\bthis bracket\b/i.test(main);
  const previousParticipant = hypothesis?.calls.findLast(call => "participant" in call && call.participant);
  const participant = possessive ?? (other && !metric(other) ? other : undefined) ?? subjectInOutcome ?? aboutParticipant ??
    (viewed ? "this bracket" : personal ? "me" : anchor?.placement?.participant ??
      (previousParticipant && "participant" in previousParticipant ? previousParticipant.participant : undefined));
  if (!participant) return clarify("Whose bracket should I use for the estimate?");
  if (aboutParticipant && tools.matchingTeams(aboutParticipant).length && !tools.participants.some(row => row.name.toLowerCase() === aboutParticipant.toLowerCase())) {
    return clarify("Do you mean that team's winning or losing outcome, and which game?");
  }
  const request: PlacementRequest = { metric: selectedMetric, participant };

  // Explicit conditions are always resolved against current, determined games,
  // so a finished game or a stale prior result cannot become a future scenario.
  if (hypothetical) {
    if (/^(?:that happens|that outcome|that result|so)$/i.test(hypothetical)) {
      const inherited = hypothesis?.hypothesis ?? hypothesis?.requiredOutcome;
      if (!inherited) return clarify("Which game outcome are you asking about?");
      request.condition = inherited;
      request.teamId = anchor?.placement?.teamId;
    } else {
      const action = /^(.*?)\s+(wins?|loses?)(?:\s+(?:to|against|over)\s+(.+?))?(?:\s+instead)?$/i.exec(hypothetical);
      const beats = /^(.*?)\s+beats?\s+(.+)$/i.exec(hypothetical);
      if (!action && !beats) return clarify("Which team should win or lose, and in which game?");
      const teamText = clean(action?.[1] ?? beats![1]);
      const opponentText = action?.[3] ?? beats?.[2];
      const pronoun = /^(?:they|he|she|that team)$/i.test(teamText);
      const previousTeam = anchor?.placement?.teamId ?? hypothesis?.hypothesis?.winnerTeamId ?? hypothesis?.requiredOutcome?.winnerTeamId;
      const ownChampion = /^my champion$/i.test(teamText) ? tools.run({ tool: "bracket_outlook", participant: "me" }) : null;
      const championId = ownChampion?.status === "available" && "championPick" in ownChampion.data ? ownChampion.data.championPick : null;
      const matches = championId ? tools.teams.filter(team => team.providerTeamId === championId)
        : pronoun && previousTeam ? tools.teams.filter(team => team.providerTeamId === previousTeam) : tools.matchingTeams(teamText);
      if (matches.length !== 1) return clarify(matches.length
        ? `Which team do you mean? ${matches.map(team => tools.teamName(team.providerTeamId)).join(" or ")}.`
        : "Which team do you mean? Try its school name or abbreviation.");
      const id = matches[0].providerTeamId;
      const opponents = opponentText ? tools.matchingTeams(clean(opponentText)) : [];
      if (opponentText && opponents.length !== 1) return clarify("Which opponent do you mean?");
      const referencedGame = pronoun ? hypothesis?.hypothesis?.gameId ?? hypothesis?.requiredOutcome?.gameId : undefined;
      if (referencedGame && tools.games.find(game => game.gameId === referencedGame)?.status === "final") {
        return clarify("That game is already decided. Would you like the current finishing estimate?");
      }
      const games = tools.games.filter(game => game.status !== "final" && (!referencedGame || game.gameId === referencedGame) && game.teams.every(Boolean) &&
        game.teams.some(team => team?.id === id) && (!opponentText || game.teams.some(team => team?.id === opponents[0].providerTeamId)));
      const game = games.length === 1 ? games[0] : games.find(game => game.gameId === currentGame);
      if (!game) return clarify(games.length ? "Which of that team's upcoming games do you mean?" : `There is no determined upcoming matchup for ${tools.teamName(id)} yet.`);
      const winner = action && /loses?/i.test(action[2]) ? game.teams.find(team => team?.id !== id)?.id : id;
      if (!winner) return clarify("Which winner are you asking about?");
      request.condition = { gameId: game.gameId, winnerTeamId: winner };
      request.teamId = id;
    }
  } else if (followup && (anchor?.hypothesis || hypothesis?.hypothesis)) {
    request.condition = anchor?.hypothesis ?? hypothesis?.hypothesis;
    request.teamId = anchor?.placement?.teamId;
  }

  if (request.condition) {
    const game = tools.games.find(game => game.gameId === request.condition?.gameId);
    if (!game || game.status === "final") return clarify("That game is already decided. Would you like the current finishing estimate?");
    if (!game.teams.every(Boolean) || !game.teams.some(team => team?.id === request.condition?.winnerTeamId)) {
      return clarify("That matchup has changed. Which upcoming outcome do you mean?");
    }
  }
  return { request };
}
