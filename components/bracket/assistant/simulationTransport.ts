import type { AssistantQuestion } from "@/lib/bracket/assistant/tools";
import { evidenceFacts } from "@/lib/bracket/assistant/evidence";
import type { AssistantPageContext } from "@/lib/bracket/assistant/presentation";
import type { SimulationState, SimulationRatingsState } from "@/lib/bracket/simulation";
import { simulationAssistantContext } from "@/lib/bracket/assistant/simulationTools";
import { AssistantError, type AssistantTransport } from "./AskBracketProvider";

export type SimulatorAssistantMode = "normal" | "slow" | "error" | "timeout" | "budget";
function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Simulator-only deterministic conversation preview; actual production question
 * interpretation is performed by the approved model. Never sends a request. */
export function simulationAssistantTransport(state: SimulationState, locked: boolean, ratings: SimulationRatingsState, mode: SimulatorAssistantMode, genuine = false, model = "gpt-6-luna", effort = "none"): AssistantTransport {
  const contextFor = (page: AssistantPageContext) => simulationAssistantContext(state, locked, ratings, page);
  return {
    async context(page, signal) { await wait(150, signal); return contextFor(page).meta; },
    async send(page, question, continuation, signal) {
      if (genuine) {
        const response = await fetch("/api/dev/cfp-assistant", { method: "POST", cache: "no-store", signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ page, state: { ...state, historyFrames: state.historyFrames?.slice(-2) }, locked, ratings, question, continuation, model, effort }) });
        const reply = await response.json().catch(() => null);
        if (!response.ok) throw new AssistantError(reply?.message ?? "Genuine AI preview is unavailable.", response.status);
        return reply;
      }
      await wait(mode === "slow" ? 4200 : 700, signal);
      if (mode === "error") throw new AssistantError("Ask the Bracket is temporarily unavailable. Please try again.", 503);
      if (mode === "timeout") throw new AssistantError("That took longer than expected. Please try again.", 408);
      if (mode === "budget") throw new AssistantError("Ask the Bracket has reached its spending limit. Please check back later.", 429);
      const { tools, meta } = contextFor(page);
      let previous: { game?: string; team?: string; participant?: string; tool?: AssistantQuestion["tool"]; metric?: "1st" | "Top 2" | "Top 3" } = {};
      try { previous = continuation ? JSON.parse(continuation) : {}; } catch { /* new conversation */ }
      const lower = question.toLowerCase();
      const reaction = /^(?:so you(?:'|’)?re saying there(?:'|’)?s a chance[?! .]*|haha(?: that(?:'|’)?s awesome)?[!. ]*|thanks[!. ]*|that(?:'|’)?s brutal[!. ]*|well,? i(?:'|’)?m screwed[!. ]*|go [a-z ]+[!]+)$/i;
      if (reaction.test(lower.trim())) {
        const answer = /chance/.test(lower) ? "Haha, here's hoping! 😄" : /brutal|screwed/.test(lower) ? "Oof. That's tournament life for you." : /thanks/.test(lower) ? "Anytime!" : "Love the energy!";
        return { status: "answer", answer, links: [], privacyKey: meta.privacyKey, continuation };
      }
      const game = page.selection.game ?? previous.game ?? tools.games.find((row) => row.status !== "final" && row.teams.every(Boolean))?.gameId;
      const mentioned = tools.participants.find((entry) => lower.includes(entry.name.toLowerCase()));
      const team = tools.teams.find((entry) => [entry.displayName, entry.abbreviation, entry.displayName.split(" ").slice(1).join(" ")].some((name) => name && lower.includes(name.toLowerCase())))?.displayName;
      const participant = /\b(me|my|i)\b/.test(lower) ? "me" : /this bracket/.test(lower) ? "this bracket" : mentioned?.ref ?? previous.participant ?? "me";
      const metric = /top 3|third/.test(lower) ? "Top 3" : /top 2|second/.test(lower) ? "Top 2" : /what about/.test(lower) ? previous.metric ?? "1st" : "1st";
      let call: AssistantQuestion;
      if (/did i pick|who wins the championship in/.test(lower)) call = lower.includes("championship") ? { tool: "bracket_outlook", participant } :
        { tool: "game_implications", participant, ...(game ? { game } : {}) };
      else if (/who picked|who has/.test(lower)) call = { tool: "find_picks", ...(team ? { team } : {}), ...(lower.includes("championship") ? { round: "championship" } : game ? { game } : {}) };
      else if (/similar|compare|different/.test(lower)) call = { tool: "compare_brackets", left: "me", right: mentioned?.ref ?? tools.participants.find((entry) => !entry.accountOwner)?.ref ?? "this bracket" };
      else if (/benefited|last result|last game|why.*chance.*(?:down|drop|fell|decreas)/.test(lower)) call = { tool: "probability_movements" };
      else if (/remaining game/.test(lower) || /root for|matters most/.test(lower) && !page.selection.game) call = { tool: "rooting_interests", participant };
      else if (/what about/.test(lower) && previous.tool === "bracket_outlook") call = { tool: "bracket_outlook", participant };
      else if (/what about/.test(lower) && previous.tool === "find_picks" && game) call = { tool: "game_implications", participant, game };
      else if (/benefits|what if|what about|wins instead|root for|result mean|either result/.test(lower) && game) call = { tool: "game_implications", participant, game };
      else if (/needs to happen|best path|possible path|example path|path to victory|path to win|how can i.*finish|why/.test(lower)) call = { tool: "paths_to_finish", participant };
      else if (/still win|top 3|top 2|chance|outlook|finish|eliminated/.test(lower)) call = { tool: "bracket_outlook", participant };
      else if (/standings|alive|eliminated|who won the competition/.test(lower)) call = { tool: "competition_standings" };
      else return { status: "unsupported", answer: "The fictional preview supports the suggested questions and common follow-ups. Live conversational interpretation will use the approved AI model.", links: [], privacyKey: meta.privacyKey, continuation };
      const result = tools.run(call);
      let facts = evidenceFacts(tools, call, result, question);
      if (call.tool === "game_implications") {
        if (/did i pick/.test(lower) || /what about me/.test(lower) && previous.tool === "find_picks") facts = facts.filter((fact) => fact.kind === "pick").slice(0, 1);
        else if (/benefits/.test(lower)) facts = facts.filter((fact) => fact.text.includes("biggest gain") && (!previous.team || fact.text.includes(previous.team))).slice(0, 1);
        else {
          const comparison = facts.find((fact) => fact.kind === "estimate" && fact.text.includes("now.\n"));
          const score = facts.filter((fact) => fact.kind === "score").slice(0, 2);
          facts = comparison ? [comparison, ...score] : facts.slice(0, 3);
        }
      } else if (call.tool === "find_picks") facts = facts.filter((fact) => !fact.link).slice(0, 3);
      else if (call.tool === "bracket_outlook") {
        const estimate = facts.find((fact) => fact.kind === "estimate" && fact.text.includes(`chance of ${metric}`));
        const status = facts.find((fact) => fact.kind === "exact");
        const score = facts.find((fact) => fact.kind === "score");
        const necessary = facts.find((fact) => fact.kind === "exact" && /needs? .*stay in contention/.test(fact.text));
        facts = (metric === "1st" ? [estimate ?? status, necessary ?? (!estimate ? score : undefined)] : [estimate ?? status]).filter((fact): fact is NonNullable<typeof fact> => Boolean(fact));
      } else if (call.tool === "probability_movements" && /\b(my|me|i)\b/.test(lower)) {
        const ownRefs = tools.participants.filter((row) => row.accountOwner && !row.managed).map((row) => row.ref);
        facts = facts.filter((fact) => fact.kind === "unavailable" || !fact.link || ownRefs.includes(fact.link.ref)).slice(0, 2);
      }
      else if (call.tool === "rooting_interests") facts = facts.filter((fact) => fact.kind === "estimate" || fact.kind === "exact").slice(0, 3);
      else facts = facts.slice(0, 3);
      if (!facts.length) facts = evidenceFacts(tools, call, result, question).slice(0, 2);
      const links = facts.flatMap((fact) => {
        if (!fact.link) return [];
        const params = new URLSearchParams({ ref: fact.link.ref, destination: fact.link.destination, ...(fact.link.gameId ? { game: fact.link.gameId } : {}) });
        return [{ href: `/dev/cfp-simulation?${params}`, label: fact.link.destination === "game" ? "Game Implications" : fact.link.destination === "bracket" ? "View Bracket" : "View Insights" }];
      }).filter((link, i, list) => list.findIndex((other) => other.href === link.href) === i).slice(0, 2);
      return { status: result.status === "clarification_required" ? "clarification" : result.status === "unavailable" ? "unsupported" : "answer",
        answer: facts.map((fact, index) => (index ? index === 1 && call.tool === "bracket_outlook" ? " " : "\n\n" : "") + fact.text).join(""), links, privacyKey: meta.privacyKey,
        continuation: JSON.stringify({ game, team: team ?? previous.team, participant, tool: call.tool, metric }) };
    },
  };
}
