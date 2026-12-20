import { localPreviewConfig, reserveLocalPreview, localPreviewCap } from "@/lib/bracket/assistant/localPreview.server";
import { assistantLimits } from "@/lib/bracket/assistant/config";
import { readContinuation, writeContinuation } from "@/lib/bracket/assistant/context";
import { runAssistantTurn, socialAcknowledgment } from "@/lib/bracket/assistant/conversation";
import { openAiProvider } from "@/lib/bracket/assistant/provider.server";
import { simulationAssistantContext } from "@/lib/bracket/assistant/simulationTools";
import { simulationPresets, simulationTeams, simulationTopology, simulationEntriesFor, type SimulationState, type SimulationRatingsState } from "@/lib/bracket/simulation";
import { validateBracketResults } from "@/lib/bracket/scoring";
import { resolveBracketGame } from "@/lib/bracket/topology";
import type { AssistantPageContext, AssistantReply } from "@/lib/bracket/assistant/presentation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message: string, status: number) => json({ message }, status);
const gameIds = new Set(simulationTopology.games.map((game) => game.id));
const teamIds = new Set(simulationTeams.map((team) => team.providerTeamId));
const phases = new Set(["pregame", "live", "provider_final", "official_final"]);
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));

function fixtureState(value: unknown): SimulationState {
  if (!record(value)) throw Error("Invalid fixture");
  const { preset, results, phases: gamePhases, winners, revision, championshipTotal, historyFrames } = value;
  if (preset !== undefined && !simulationPresets.some((row) => row.id === preset) ||
    !Number.isSafeInteger(revision) || Number(revision) < 0 || Number(revision) > 100000) throw Error("Invalid fixture");
  function map<T extends string>(input: unknown, allowed: Set<string>): Record<string, T> {
    if (!record(input) || Object.entries(input).some(([key, val]) => !gameIds.has(key) || typeof val !== "string" || !allowed.has(val))) throw Error("Invalid fixture map");
    return Object.fromEntries(Object.entries(input)) as Record<string, T>;
  }
  function frame(input: unknown) {
    if (!record(input)) throw Error("Invalid result frame");
    const official = map<string>(input.results, teamIds);
    validateBracketResults(simulationTopology, official);
    const total = input.championshipTotal;
    if (total !== undefined && (!official.champ || !Number.isSafeInteger(total) || Number(total) < 1 || Number(total) > 200)) throw Error("Invalid championship total");
    return { results: official, ...(total === undefined ? {} : { championshipTotal: total as number }) };
  }
  const current = frame({ results, championshipTotal });
  const state: SimulationState = { ...current, preset: preset as string | undefined, revision: revision as number,
    phases: map<SimulationState["phases"][string]>(gamePhases, phases), winners: map<string>(winners, teamIds) };
  for (const game of gameIds) {
    const phase = state.phases[game] ?? "pregame";
    if (Boolean(state.results[game]) !== (phase === "official_final")) throw Error("Invalid game state");
    if (phase !== "pregame" && !resolveBracketGame(simulationTopology, game, state.results).teamIds.every(Boolean)) throw Error("Unresolved game");
    if (state.winners[game] && !resolveBracketGame(simulationTopology, game, state.results).teamIds.includes(state.winners[game])) throw Error("Invalid winner");
    if (state.results[game] && state.results[game] !== state.winners[game]) throw Error("Inconsistent winner");
  }
  if (historyFrames !== undefined) {
    if (!Array.isArray(historyFrames) || historyFrames.length > 2) throw Error("Invalid history");
    state.historyFrames = historyFrames.map(frame);
    const last = state.historyFrames.at(-1);
    if (last && (JSON.stringify(last.results) !== JSON.stringify(state.results) || last.championshipTotal !== state.championshipTotal)) throw Error("Inconsistent history");
  }
  return state;
}

export async function POST(request: Request) {
  let config = localPreviewConfig();
  const started = performance.now();
  const timing: { stage: string; ms: number }[] = [];
  const trace = (stage: string, ms: number) => timing.push({ stage, ms: Math.round(ms) });
  const host = request.headers.get("host");
  const origin = request.headers.get("origin");
  if (!config || !host || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host) ||
    origin !== `http://${host}` || request.headers.get("sec-fetch-site") === "cross-site") return error("Local AI preview is unavailable.", 404);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return error("Invalid request.", 400);
  let reservation: Awaited<ReturnType<typeof reserveLocalPreview>> = null;
  try {
    const raw = await request.text();
    if (raw.length > 15000) return error("Invalid simulation.", 400);
    const body = JSON.parse(raw);
    if (!record(body) || typeof body.question !== "string" || !body.question.trim() || body.question.length > assistantLimits.maxQuestionChars ||
      typeof body.locked !== "boolean" || !["available", "missing", "stale"].includes(String(body.ratings)) ||
      body.continuation !== undefined && (typeof body.continuation !== "string" || body.continuation.length > 6000) || !record(body.page)) return error("Invalid simulation question.", 400);
    if (body.model !== undefined && typeof body.model !== "string" || body.effort !== undefined && typeof body.effort !== "string") return error("Invalid model configuration.", 400);
    const selected = localPreviewConfig(process.env, body.model as string | undefined, body.effort as string | undefined);
    if (!selected) return error("Invalid model configuration.", 400);
    config = selected;
    const state = fixtureState(body.state);
    const page = body.page;
    if (!["simulation-group", "another-group"].includes(String(page.groupId)) ||
      !["cfp-simulation", "cfp-test-simulation"].includes(String(page.contestId)) ||
      !["home", "bracket", "standings", "live", "insights", "game"].includes(String(page.page)) || !record(page.selection)) return error("Invalid simulation context.", 400);
    const selection = page.selection;
    if (!simulationEntriesFor(state).some((entry) => entry.id === selection.entryId) ||
      selection.game !== undefined && (typeof selection.game !== "string" || !gameIds.has(selection.game))) return error("Invalid simulation selection.", 400);
    const safePage = { groupId: page.groupId, contestId: page.contestId, page: page.page,
      selection: { entryId: selection.entryId, game: selection.game } } as AssistantPageContext;
    const dataStart = performance.now();
    const { tools, meta, viewedBracket } = simulationAssistantContext(state, body.locked, body.ratings as SimulationRatingsState, safePage, Boolean(socialAcknowledgment(body.question)));
    trace("data_and_calculations", performance.now() - dataStart);
    const scope = { userId: "local-fictional-owner", groupId: safePage.groupId, contestId: safePage.contestId, privacy: meta.privacyKey };
    const prior = readContinuation(body.continuation as string | undefined, scope, config.contextSecret);
    const budgetStart = performance.now();
    reservation = await reserveLocalPreview(config.ledger, config.reserve, false, localPreviewCap, { minimum: config.reserve / assistantLimits.maxCalls, comparison: true });
    trace("budget_authorization", performance.now() - budgetStart);
    if (!reservation) return error("The local AI preview has reached its budget or rate limit. Try the free simulator.", 429);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(assistantLimits.timeoutMs)]);
    const provider = openAiProvider(config.apiKey, config.model, config.serviceTier);
    const result = await runAssistantTurn({ tools, viewedBracket, currentGame: safePage.selection.game, currentPage: safePage.page,
      question: body.question.trim(), prior, config: { ...config, reserve: reservation.amount }, provider, signal, trace, verifyCurrent: async () => !signal.aborted });
    const settle = reservation; reservation = null;
    const settleStart = performance.now();
    await settle.finish(result.usage);
    trace("budget_settlement", performance.now() - settleStart);
    trace("total", performance.now() - started);
    console.info("Local assistant timing", JSON.stringify({ model: config.model, effort: config.effort, serviceTier: config.serviceTier, timing, usage: result.usage }));
    const links = result.facts.flatMap((fact) => {
      if (!fact.link || !result.linkFactIds.includes(fact.id)) return [];
      const params = new URLSearchParams({ ref: fact.link.ref, destination: fact.link.destination, ...(fact.link.gameId ? { game: fact.link.gameId } : {}) });
      return [{ href: `/dev/cfp-simulation?${params}`, label: fact.link.destination === "game" ? "Game Implications" : fact.link.destination === "bracket" ? "View Bracket" : "View Insights" }];
    }).filter((link, i, list) => list.findIndex((other) => other.href === link.href) === i);
    return json({ status: result.kind, answer: result.text, links, privacyKey: meta.privacyKey,
      continuation: writeContinuation([...prior, result.turn], scope, config.contextSecret) } satisfies AssistantReply);
  } catch {
    return error("The genuine AI preview is temporarily unavailable.", 503);
  } finally {
    if (reservation && config) await reservation.finish({ charged: reservation.amount, reported: 0 }).catch(() => undefined);
  }
}
