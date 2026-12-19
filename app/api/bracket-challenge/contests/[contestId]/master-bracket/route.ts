import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";
import { getBracketChallengeDetail } from "@/lib/bracket/challenge.server";
import {
  createManagedEntrant,
  getContestEntryForMaster,
  getFrozenEntrySnapshot,
  getOrCreateMasterBracket,
  listAccountEntrants,
  maybeFreezeContestEntry,
  renameMasterBracket,
  saveBracketContestSelection,
} from "@/lib/bracket/masterBracket.server";
import { canAddManagedBracketEntrant, shouldFreezeBracketEntry } from "@/lib/bracket/lifecycle";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";

async function resolveContext(
  contestId: string,
) {
  const user = await getCurrentUser();

  if (!user) {
    return {
      error: NextResponse.json(
        {
          success: false,
          error: "Unauthorized",
        },
        { status: 401 },
      ),
    };
  }

  const challenge =
    await getBracketChallengeDetail(
      user,
      contestId,
    );

  if (!challenge) {
    return {
      error: NextResponse.json(
        {
          success: false,
          error:
            "Bracket Challenge not found for the active Group.",
        },
        { status: 404 },
      ),
    };
  }

  return {
    user,
    challenge,
  };
}

export async function GET(
  _request: Request,
  context: {
    params: Promise<{
      contestId: string;
    }>;
  },
) {
  try {
    const { contestId } =
      await context.params;

    const resolved =
      await resolveContext(contestId);

    if ("error" in resolved) {
      return resolved.error;
    }

    const url = new URL(_request.url);
    const entryId = Number(url.searchParams.get("entryId") ?? "");
    const entrantId = url.searchParams.get("entrantId");
    const bracketNumber = Number(url.searchParams.get("bracketNumber") ?? "1");

    if (!Number.isInteger(bracketNumber) || bracketNumber < 1) {
      throw new Error("Invalid bracket number.");
    }

    const locked = shouldFreezeBracketEntry({ contestStatus: resolved.challenge.contest.status, contestLockAt: resolved.challenge.contest.lockAt });
    if (locked) {
      const entryResult = await supabaseAdmin.from("bracket_entries")
        .select("id, entrant_id, master_bracket_id, status, locked_at, picks_snapshot, rules_snapshot, tiebreaker_value, bracket_master_brackets(bracket_number, name), bracket_entrants(account_user_id, managing_user_id, display_name)")
        .eq("contest_id", contestId).eq("competition_id", resolved.challenge.competition.id);
      if (entryResult.error) throw new Error(`Failed to load frozen bracket: ${entryResult.error.message}`);
      const entries = entryResult.data ?? [];
      if (entries.some((entry) => !entry.locked_at || !entry.picks_snapshot || !entry.rules_snapshot)) {
        return NextResponse.json({ success: false, error: "Frozen brackets are still being prepared. Refresh shortly." }, { status: 409 });
      }
      const subjects = entries.map((entry) => {
        const entrant = Array.isArray(entry.bracket_entrants) ? entry.bracket_entrants[0] : entry.bracket_entrants;
        const master = Array.isArray(entry.bracket_master_brackets) ? entry.bracket_master_brackets[0] : entry.bracket_master_brackets;
        const number = master?.bracket_number ?? 1;
        return { entryId: entry.id, entrantId: entry.entrant_id, bracketNumber: number,
          label: resolved.challenge.contest.maxBracketsPerEntrant === 1 && !master?.name ? entrant?.display_name : `${entrant?.display_name} · ${master?.name || `Bracket ${number}`}`,
          entrantName: entrant?.display_name ?? null, isAccountOwner: entrant?.account_user_id === resolved.user.id,
          isManagedByViewer: entrant?.managing_user_id === resolved.user.id };
      });
      const selected = subjects.find((subject) => entryId > 0 ? subject.entryId === entryId : entrantId && subject.entrantId === entrantId && subject.bracketNumber === bracketNumber)
        ?? subjects.find((subject) => subject.isAccountOwner && subject.bracketNumber === 1)
        ?? subjects.find((subject) => subject.isAccountOwner) ?? subjects.find((subject) => subject.isManagedByViewer);
      const entry = entries.find((row) => row.id === selected?.entryId);
      if (!entry || !selected) return NextResponse.json({ success: true, entrants: [], subjects, contestEntry: null, masterBracket: null }, { headers: { "Cache-Control": "no-store" } });
      const master = Array.isArray(entry.bracket_master_brackets) ? entry.bracket_master_brackets[0] : entry.bracket_master_brackets;
      return NextResponse.json({ success: true, entrants: [], subjects, selectedEntrantId: entry.entrant_id,
        contestEntry: { id: entry.id, status: entry.status, lockedAt: entry.locked_at },
        masterBracket: { id: entry.master_bracket_id, bracketNumber: selected.bracketNumber, name: master?.name ?? null,
          entrantName: selected.entrantName, status: entry.status, tiebreakerValue: entry.tiebreaker_value,
          rulesSnapshot: entry.rules_snapshot, picks: entry.picks_snapshot ?? {}, readOnly: !selected.isAccountOwner && !selected.isManagedByViewer },
      }, { headers: { "Cache-Control": "no-store" } });
    }
    if (entryId > 0) return NextResponse.json({ success: false, error: "This bracket is private until the contest locks." }, { status: 403 });

    if (
      bracketNumber >
      resolved.challenge.contest.maxBracketsPerEntrant
    ) {
      throw new Error(
        "This entrant has reached the contest bracket limit.",
      );
    }

    const entrants = await listAccountEntrants(resolved.user);
    const selectedEntrantId = entrants.some((entrant) => entrant.id === entrantId) ? entrantId! : entrants.find((entrant) => entrant.kind === "account")?.id;
    if (!selectedEntrantId) throw new Error("Unable to find your primary entrant.");
    const masterBracket = await getOrCreateMasterBracket(resolved.user, resolved.challenge.competition.id, bracketNumber, selectedEntrantId);
    const namesResult = await supabaseAdmin.from("bracket_master_brackets")
      .select("bracket_number, name")
      .eq("competition_id", resolved.challenge.competition.id)
      .eq("entrant_id", selectedEntrantId);
    if (namesResult.error) throw new Error(`Failed to load bracket names: ${namesResult.error.message}`);
    const entry = await getContestEntryForMaster(contestId, masterBracket.id);
    if (entry && !entry.locked_at) await maybeFreezeContestEntry({ entryId: entry.id, contestStatus: resolved.challenge.contest.status, contestLockAt: resolved.challenge.contest.lockAt });
    const frozen = entry ? await getFrozenEntrySnapshot(entry.id) : null;

    return NextResponse.json(
      {
        success: true,
        entrants,
        selectedEntrantId,
        bracketNames: Object.fromEntries((namesResult.data ?? []).map((row) => [row.bracket_number, row.name])),
        contestEntry: entry ? { id: entry.id, status: entry.status, lockedAt: entry.locked_at } : null,
        masterBracket: frozen ? { ...masterBracket, status: frozen.status, picks: frozen.picks_snapshot ?? {}, tiebreakerValue: frozen.tiebreaker_value } : masterBracket,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    console.error(
      "Failed to load master bracket",
      error,
    );

    return NextResponse.json(
      {
        success: false,
        error:
          "Unable to load your bracket.",
      },
      { status: 500 },
    );
  }
}

export async function PATCH(
  request: Request,
  context: {
    params: Promise<{
      contestId: string;
    }>;
  },
) {
  try {
    const { contestId } =
      await context.params;

    const resolved =
      await resolveContext(contestId);

    if ("error" in resolved) {
      return resolved.error;
    }

    const body = await request.json();

    const entrantId = typeof body?.entrantId === "string" ? body.entrantId : undefined;
    const bracketNumber = Number(body?.bracketNumber ?? 1);

    if (!Number.isInteger(bracketNumber) || bracketNumber < 1) {
      throw new Error("Invalid bracket number.");
    }

    if (
      bracketNumber >
      resolved.challenge.contest.maxBracketsPerEntrant
    ) {
      throw new Error(
        "This entrant has reached the contest bracket limit.",
      );
    }

    if (body?.action === "rename") {
      if (!entrantId) throw new Error("Entrant is required to rename a bracket.");
      const renamed = await renameMasterBracket(resolved.user, {
        competitionId: resolved.challenge.competition.id, entrantId, bracketNumber, name: body.name,
      });
      return NextResponse.json({ success: true, ...renamed }, { headers: { "Cache-Control": "no-store" } });
    }

    const hasTiebreaker = body?.tiebreakerValue !== undefined;
    if (hasTiebreaker && (!Number.isInteger(body.tiebreakerValue) || body.tiebreakerValue < 0 || body.tiebreakerValue > 999)) {
      throw new Error("Championship total must be a whole number from 0 to 999.");
    }
    const result = await saveBracketContestSelection(resolved.user, {
      contestId, entrantId, bracketNumber,
      selection: hasTiebreaker
        ? { tiebreakerValue: body.tiebreakerValue }
        : {
            gameKey: typeof body?.gameKey === "string" ? body.gameKey.trim() : "",
            teamId: typeof body?.teamId === "string" ? body.teamId.trim() : "",
          },
    });

    return NextResponse.json(
      {
        success: true,
        ...result,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    console.error(
      "Failed to save bracket pick",
      error,
    );

    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Unable to save bracket pick.",
      },
      { status: 400 },
    );
  }
}

export async function POST(request: Request, context: { params: Promise<{ contestId: string }> }) {
  try {
    const { contestId } = await context.params;
    const resolved = await resolveContext(contestId);
    if ("error" in resolved) return resolved.error;
    const body = await request.json();
    if (body?.action !== "createManagedEntrant") return NextResponse.json({ success: false, error: "Unsupported action." }, { status: 400 });
    if (!resolved.challenge.contest.managedEntrantsAllowed) return NextResponse.json({ success: false, error: "Managed entrants are not allowed in this contest." }, { status: 400 });
    if (!canAddManagedBracketEntrant({ contestStatus: resolved.challenge.contest.status, contestLockAt: resolved.challenge.contest.lockAt })) return NextResponse.json({ success: false, error: "This contest is not accepting entrants." }, { status: 400 });
    const entrant = await createManagedEntrant(resolved.user, typeof body?.displayName === "string" ? body.displayName : "");
    return NextResponse.json({ success: true, entrant }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Unable to create entrant." }, { status: 400 });
  }
}
