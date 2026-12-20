import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { assistantConfig, assistantLimits } from "@/lib/bracket/assistant/config";
import { loadBracketAssistantTools } from "@/lib/bracket/assistant/access.server";
import { reserveAssistantBudget, settleAssistantBudget } from "@/lib/bracket/assistant/budget.server";
import { readContinuation, writeContinuation } from "@/lib/bracket/assistant/context";
import { runAssistantTurn, socialAcknowledgment } from "@/lib/bracket/assistant/conversation";
import { openAiProvider } from "@/lib/bracket/assistant/provider.server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 45;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const response = (message: string, status: number) => NextResponse.json({ status: "unavailable", message }, { status, headers: { "Cache-Control": "no-store" } });

function parseContext(context: unknown) {
  if (!context || typeof context !== "object" || Array.isArray(context) ||
    Object.keys(context).some((key) => !["entryId", "entrantId", "bracketNumber", "game"].includes(key))) return null;
  const { entryId, entrantId, bracketNumber, game } = context as Record<string,unknown>;
  if (entryId !== undefined && (!Number.isSafeInteger(entryId) || (entryId as number) < 1) ||
    entrantId !== undefined && (typeof entrantId !== "string" || !uuid.test(entrantId) || entryId !== undefined || !Number.isSafeInteger(bracketNumber) || (bracketNumber as number) < 1) ||
    bracketNumber !== undefined && entrantId === undefined || game !== undefined && (typeof game !== "string" || game.length > 100)) return null;
  return { entryId: entryId as number | undefined, entrantId: entrantId as string | undefined, bracketNumber: bracketNumber as number | undefined, game: game as string | undefined };
}

function privacyKey(tools: Extract<Awaited<ReturnType<typeof loadBracketAssistantTools>>, { status: "available" }>["tools"]) {
  return createHash("sha256").update(JSON.stringify([tools.metadata.scope, tools.participants.map(({ ref, accountOwner, managed }) => [ref, accountOwner, managed])])).digest("hex");
}

/** Authorized read-only panel context, fetched only when the assistant is opened.
 * No spending reservation or OpenAI call is made by this endpoint. */
export async function GET(request: Request, { params }: { params: Promise<{ contestId: string }> }) {
  if (!assistantConfig(process.env)) return response("Ask the Bracket is not available yet.", 503);
  try {
    const { contestId } = await params;
    if (!uuid.test(contestId)) return response("Contest not found.", 404);
    const query = new URL(request.url).searchParams;
    const context = parseContext(Object.fromEntries([...query].map(([key, value]) => [key, key === "entryId" || key === "bracketNumber" ? Number(value) : value])));
    if (!context) return response("Invalid bracket context.", 400);
    const access = await loadBracketAssistantTools(contestId, context);
    if (access.status === "unauthenticated") return response("Sign in to Ask the Bracket.", 401);
    if (access.status === "not_found") return response("Contest not found in the active Group.", 404);
    if (access.status !== "available") return response("Bracket information is temporarily unavailable. Please try again.", 503);
    const { tools } = access;
    const viewed = tools.participants.find((entry) => entry.ref === access.viewedBracket);
    const game = tools.games.find((row) => row.gameId === context.game);
    return NextResponse.json({
      groupId: tools.metadata.groupId, contestId, privacyKey: privacyKey(tools),
      groupName: access.groupName, competitionName: access.competitionName,
      viewedName: viewed?.name ?? null, viewedIsOwner: viewed?.accountOwner ?? false,
      ownCount: tools.participants.filter((entry) => entry.accountOwner).length,
      hasOthers: tools.participants.some((entry) => !entry.accountOwner && !entry.managed),
      scope: tools.metadata.scope, exact: tools.metadata.capabilities.exact,
      probabilities: tools.metadata.capabilities.probabilities, history: tools.metadata.capabilities.history,
      hasOfficialResults: Object.keys(tools.metadata.officialResults).length > 0,
      hasUpcoming: tools.games.some((row) => row.status !== "final" && row.teams.every(Boolean)),
      gameLabel: game?.teams.every(Boolean) ? game.teams.map((team) => team!.name).join(" vs. ") : null,
      gameFinal: game?.status === "final",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch { return response("Bracket information is temporarily unavailable. Please try again.", 503); }
}

async function requestBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    size += item.value.byteLength;
    if (size > 10000) { await reader.cancel(); return null; }
    chunks.push(item.value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string,unknown>; } catch { return null; }
}

export async function POST(request: Request, { params }: { params: Promise<{ contestId: string }> }) {
  const config = assistantConfig(process.env);
  const started = performance.now();
  const timing: {stage: string; ms: number}[] = [];
  const trace = (stage: string, ms: number) => timing.push({stage, ms: Math.round(ms)});
  if (!config) return response("Ask the Bracket is not available yet.", 503);
  const origin = request.headers.get("origin");
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get("sec-fetch-site") === "cross-site" ||
    !request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return response("Invalid request.", 400);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(assistantLimits.timeoutMs)]);
  try {
    const { contestId } = await params;
    if (!uuid.test(contestId)) return response("Contest not found.", 404);
    const body = await requestBody(request);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((key) => !["question", "requestId", "continuation", "context", "page"].includes(key)) ||
      typeof body.question !== "string" || !body.question.trim() || body.question.length > assistantLimits.maxQuestionChars ||
      typeof body.requestId !== "string" || !uuid.test(body.requestId) ||
      body.page !== undefined && (typeof body.page !== "string" || !["home", "bracket", "standings", "live", "insights", "game"].includes(body.page)) ||
      body.continuation !== undefined && (typeof body.continuation !== "string" || body.continuation.length > 6000)) return response("Invalid question or conversation.", 400);
    const context = parseContext(body.context ?? {});
    if (!context) return response("Invalid bracket context.", 400);
    const { game } = context;
    const access = await loadBracketAssistantTools(contestId, context, { skipAnalytics: Boolean(socialAcknowledgment(body.question)), trace });
    if (access.status === "unauthenticated") return response("Sign in to Ask the Bracket.", 401);
    if (access.status === "not_found") return response("Contest not found in the active Group.", 404);
    if (access.status !== "available" || signal.aborted) return response("Bracket information is temporarily unavailable. Please try again.", 503);
    if (access.tools.metadata.scope === "snapshots_pending") return response("The frozen brackets are still being prepared. Please try again shortly.", 503);
    const { userId, tools } = access;
    const budgetStart = performance.now();
    const reservation = await reserveAssistantBudget(body.requestId, userId, contestId, config);
    trace("budget_authorization", performance.now() - budgetStart);
    if (reservation.status !== "reserved") {
      if (reservation.status === "budget_limit") return response("Ask the Bracket has reached its spending limit. Please check back later.", 429);
      if (reservation.status === "rate_limit" || reservation.status === "busy" || reservation.status === "duplicate") return response("Please wait before asking another question.", 429);
      return response("Ask the Bracket is temporarily unavailable.", 503);
    }
    // The scope binds continuation to current user, contest, Group and authorized subjects.
    const privacy = privacyKey(tools);
    const scope = { userId, groupId: tools.metadata.groupId, contestId, privacy };
    const prior = readContinuation(body.continuation as string | undefined, scope, config.contextSecret);
    const lease = reservation.lease_until ? Date.parse(reservation.lease_until) : NaN;
    // A missing or expired lease is treated as an uncertain reservation and never sent to OpenAI.
    if (!Number.isFinite(lease) || lease <= Date.now() || signal.aborted) return response("Ask the Bracket is temporarily unavailable.", 503);
    const timeLeft = Math.min(assistantLimits.timeoutMs, lease - Date.now() - 1000);
    if (timeLeft <= 0) return response("Ask the Bracket is temporarily unavailable.", 503);
    const turnSignal = AbortSignal.any([signal, AbortSignal.timeout(timeLeft)]);
    const currentGame = typeof game === "string" && tools.games.some((row) => row.gameId === game) ? game : undefined;
    const result = await runAssistantTurn({ tools, viewedBracket: access.viewedBracket, currentGame, question: body.question.trim(),
      currentPage: body.page as string | undefined, prior, config, provider: openAiProvider(config.apiKey, config.model, config.serviceTier), signal: turnSignal, trace, verifyCurrent: access.verifyCurrent });
    // Reconciliation failure leaves the durable maximum reservation charged.
    const settleStart = performance.now();
    const settled = await settleAssistantBudget(body.requestId, userId, result.usage, result.kind !== "unsupported");
    trace("budget_settlement", performance.now() - settleStart);
    if (!settled) return response("Ask the Bracket is temporarily unavailable.", 503);
    const finalCheckStart = performance.now();
    const current = !turnSignal.aborted && await access.verifyCurrent();
    trace("delivery_authorization", performance.now() - finalCheckStart);
    if (!current) return response("The bracket information changed or the request timed out. Please ask again.", 409);
    const links = result.facts.flatMap((fact) => {
      if (!result.linkFactIds.includes(fact.id) || !fact.link) return [];
      const href = access.linkFor(fact.link.ref, fact.link.destination, fact.link.gameId);
      return href ? [{ href, label: fact.link.destination === "bracket" ? "View Bracket" : fact.link.destination === "game" ? "Game Implications" : "View Insights" }] : [];
    }).filter((link, index, all) => all.findIndex((candidate) => candidate.href === link.href) === index);
    const continuation = writeContinuation([...prior, result.turn], scope, config.contextSecret);
    trace("total", performance.now() - started);
    if (process.env.ASK_BRACKET_TRACE_LATENCY === "true") console.info("Assistant timing", JSON.stringify({model: config.model, effort: config.effort, serviceTier: config.serviceTier, calls: result.usage.calls, timing}));
    return NextResponse.json({ status: result.kind, answer: result.text, links, continuation,
      evidence: result.facts.map(({ id, kind, text }) => ({ id, kind, text })), asOf: tools.metadata.asOf,
      resultsVersion: tools.metadata.resultsVersion, probabilityModel: tools.metadata.probabilityModel, privacyKey: privacy,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return response("Ask the Bracket is temporarily unavailable. Please try again shortly.", 503);
  }
}
