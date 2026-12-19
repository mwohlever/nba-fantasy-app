import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getBracketGameImplications } from "@/lib/bracket/gameImplications.server";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ contestId: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { contestId } = await context.params;
    const params = new URL(request.url).searchParams;
    const overview = params.get("overview");
    if (overview !== null && overview !== "participant" && overview !== "competition") {
      return NextResponse.json({ error: "Invalid Insights perspective." }, { status: 400 });
    }
    const entryId = overview !== "competition" && params.has("entryId") ? Number(params.get("entryId")) : undefined;
    const entrantId = overview === "competition" ? undefined : params.get("entrantId") ?? undefined;
    const bracketNumber = overview !== "competition" && params.has("bracketNumber") ? Number(params.get("bracketNumber")) : undefined;
    if ((entryId !== undefined && (!Number.isSafeInteger(entryId) || entryId < 1)) ||
      (entrantId !== undefined && (!entrantId || entryId !== undefined || !Number.isSafeInteger(bracketNumber) || bracketNumber! < 1)) ||
      (bracketNumber !== undefined && !entrantId))
      return NextResponse.json({ error: "Invalid bracket identity." }, { status: 400 });
    const watch = params.get("watch") === "1";
    const result = await getBracketGameImplications(user, contestId, {
      gameId: watch || overview ? undefined : params.get("gameId") ?? undefined,
      ...(overview !== "competition" ? { entryId, entrantId, bracketNumber } : {}), watch: !overview && watch, overview: overview ?? undefined,
    });
    if (!result) return NextResponse.json({ error: "Contest not found in active Group." }, { status: 404 });
    if ("error" in result) return NextResponse.json(result, { status: 404 });
    const response = overview ? {
      contestId: result.contestId, groupId: result.groupId, contestLock: result.contestLock,
      subjects: overview === "participant" ? result.subjects : [], subject: result.subject,
      poolState: result.poolState, readiness: result.readiness,
      participant: result.overview?.participant ?? null, competition: result.overview?.competition ?? null,
      probability: result.probability,
    } : watch ? {
      contestId: result.contestId, groupId: result.groupId, subjects: result.subjects, subject: result.subject,
      poolState: result.poolState, readiness: result.readiness, games: result.watchGames ?? [],
    } : result;
    return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Failed to load bracket game implications", error);
    return NextResponse.json({ error: "Unable to load implications." }, { status: 500 });
  }
}
