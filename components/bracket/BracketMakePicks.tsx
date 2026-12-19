"use client";

import { useRef, useState, type TouchEvent } from "react";

type Game = {
  id: number;
  gameKey: string;
  roundKey: string;
  roundOrder: number;
  gameOrder: number;
  sourceATeamId: string | null;
  sourceAGameId: number | null;
  sourceASeed: number | null;
  sourceBTeamId: string | null;
  sourceBGameId: number | null;
  sourceBSeed: number | null;
};

type Team = {
  seed: number;
  providerTeamId: string;
  displayName: string;
  abbreviation: string | null;
  logoUrl: string | null;
};

type Props = {
  games: Game[];
  teams: Team[];
  picks: Record<
    string,
    string | null | undefined
  >;
  editable: boolean;
  editableGameKeys?: Set<string>;
  savingGameKey: string | null;
  onPick: (
    gameKey: string,
    teamId: string,
  ) => void;
  championshipTiebreaker: {
    decidesRank?: boolean;
    value: string;
    disabled: boolean;
    readOnly?: boolean;
    saving: boolean;
    onChange: (value: string) => void;
    onSave: () => void;
  };
};

const SWIPE_DISTANCE = 56;
const SWIPE_AXIS_RATIO = 1.4;

const ROUND_LABELS: Record<string, string> = {
  first_round: "First Round",
  quarterfinal: "Quarterfinals",
  semifinal: "Semifinals",
  championship: "Championship",
};

export default function BracketMakePicks({
  games,
  teams,
  picks,
  editable,
  editableGameKeys,
  savingGameKey,
  onPick,
  championshipTiebreaker,
}: Props) {
  const rounds = [
    ...new Map(
      games
        .slice()
        .sort(
          (a, b) =>
            a.roundOrder - b.roundOrder,
        )
        .map((game) => [
          game.roundOrder,
          {
            roundOrder: game.roundOrder,
            roundKey: game.roundKey,
          },
        ]),
    ).values(),
  ];

  const firstIncompleteRound =
    rounds.find((round) =>
      games.some(
        (game) =>
          game.roundOrder ===
            round.roundOrder &&
          !picks[game.gameKey],
      ),
    ) ?? rounds[rounds.length - 1];

  const initialRound =
    firstIncompleteRound?.roundOrder ?? 1;

  const [activeRound, setActiveRound] = useState(initialRound);
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressClickUntil = useRef(0);
  const roundIndex = rounds.findIndex((round) => round.roundOrder === activeRound);

  function startSwipe(event: TouchEvent<HTMLDivElement>) {
    swipe.current = null;
    suppressClickUntil.current = 0;
    if (event.touches.length !== 1 ||
        (event.target instanceof Element && event.target.closest("[data-round-swipe-ignore]"))) return;
    const touch = event.touches[0];
    swipe.current = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
  }

  function trackSwipe(event: TouchEvent<HTMLDivElement>) {
    const start = swipe.current;
    if (!start) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || touch.identifier !== start.id) {
      swipe.current = null;
      return;
    }
    const vertical = Math.abs(touch.clientY - start.y);
    if (vertical >= 12 && vertical >= Math.abs(touch.clientX - start.x)) swipe.current = null;
  }

  function endSwipe(event: TouchEvent<HTMLDivElement>) {
    const start = swipe.current;
    swipe.current = null;
    if (!start || event.touches.length) return;
    const touch = Array.from(event.changedTouches).find((item) => item.identifier === start.id);
    if (!touch) return;
    const horizontal = touch.clientX - start.x;
    const vertical = touch.clientY - start.y;
    if (Math.abs(horizontal) < SWIPE_DISTANCE || Math.abs(horizontal) < SWIPE_AXIS_RATIO * Math.abs(vertical)) return;

    suppressClickUntil.current = Date.now() + 400;
    const nextRound = rounds[roundIndex + (horizontal < 0 ? 1 : -1)];
    if (roundIndex >= 0 && nextRound) setActiveRound(nextRound.roundOrder);
  }

  const gameById = new Map(
    games.map((game) => [game.id, game]),
  );

  const teamById = new Map(
    teams.map((team) => [
      team.providerTeamId,
      team,
    ]),
  );

  function resolveSource(
    teamId: string | null,
    sourceGameId: number | null,
    seed: number | null,
  ) {
    if (teamId) {
      const team = teamById.get(teamId);

      return {
        teamId,
        seed: seed ?? team?.seed ?? null,
        name:
          team?.displayName ?? teamId,
        abbreviation:
          team?.abbreviation ?? null,
        logoUrl: team?.logoUrl ?? null,
      };
    }

    if (sourceGameId !== null) {
      const sourceGame =
        gameById.get(sourceGameId);

      if (!sourceGame) {
        return {
          teamId: null,
          seed: null,
          name: "Previous game winner",
          abbreviation: null,
          logoUrl: null,
        };
      }

      const pickedTeamId =
        picks[sourceGame.gameKey];

      if (pickedTeamId) {
        const team =
          teamById.get(pickedTeamId);

        return {
          teamId: pickedTeamId,
          seed: team?.seed ?? null,
          name:
            team?.displayName ??
            pickedTeamId,
          abbreviation:
            team?.abbreviation ?? null,
          logoUrl:
            team?.logoUrl ?? null,
        };
      }

      return {
        teamId: null,
        seed: null,
        name: `Winner of ${sourceGame.gameKey.toUpperCase()}`,
        abbreviation: null,
        logoUrl: null,
      };
    }

    return {
      teamId: null,
      seed: null,
      name: "TBD",
      abbreviation: null,
      logoUrl: null,
    };
  }

  const activeGames = games
    .filter(
      (game) =>
        game.roundOrder === activeRound,
    )
    .sort(
      (a, b) =>
        a.gameOrder - b.gameOrder,
    );

  function TeamChoice({
    game,
    source,
  }: {
    game: Game;
    source: ReturnType<
      typeof resolveSource
    >;
  }) {
    const selected =
      source.teamId !== null &&
      picks[game.gameKey] ===
        source.teamId;

    const canPick =
      editable &&
      (editableGameKeys?.has(game.gameKey) ?? true) &&
      source.teamId !== null;

    const content = (
      <>
        <span className="w-6 shrink-0 text-right text-xs font-black text-slate-500">
          {source.seed ?? ""}
        </span>

        {source.logoUrl ? (
          <img
            src={source.logoUrl}
            alt=""
            className="h-8 w-8 shrink-0 object-contain"
          />
        ) : (
          <span className="h-8 w-8 shrink-0" />
        )}

        <span
          className={`min-w-0 flex-1 text-left text-sm font-bold ${
            source.teamId
              ? "text-slate-100"
              : "text-slate-500"
          }`}
        >
          {source.name}
        </span>

        {selected ? (
          <span className="shrink-0 text-lg font-black text-blue-300">
            ✓
          </span>
        ) : null}
      </>
    );

    if (!canPick) {
      return (
        <div className="flex min-h-14 items-center gap-3 px-3 py-2">
          {content}
        </div>
      );
    }

    return (
      <button
        type="button"
        disabled={
          savingGameKey === game.gameKey
        }
        onClick={() =>
          onPick(
            game.gameKey,
            source.teamId!,
          )
        }
        className={`flex min-h-14 w-full items-center gap-3 px-3 py-2 transition disabled:cursor-wait disabled:opacity-60 ${
          selected
            ? "bg-blue-500/15"
            : "hover:bg-slate-800"
        }`}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      className="space-y-4"
      onTouchStart={startSwipe}
      onTouchMove={trackSwipe}
      onTouchEnd={endSwipe}
      onTouchCancel={() => { swipe.current = null; }}
      onClickCapture={(event) => {
        if (event.detail === 0 || Date.now() >= suppressClickUntil.current) return;
        const click = event.nativeEvent;
        if ("pointerType" in click && click.pointerType && click.pointerType !== "touch") return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div data-round-swipe-ignore className="-mx-1 overflow-x-auto px-1 pb-1">
        <div className="flex min-w-max gap-2">
          {rounds.map((round) => {
            const roundGames =
              games.filter(
                (game) =>
                  game.roundOrder ===
                  round.roundOrder,
              );

            const made =
              roundGames.filter(
                (game) =>
                  Boolean(
                    picks[game.gameKey],
                  ),
              ).length;

            const active =
              activeRound ===
              round.roundOrder;

            return (
              <button
                key={round.roundOrder}
                type="button"
                aria-current={active ? "true" : undefined}
                onClick={() =>
                  setActiveRound(
                    round.roundOrder,
                  )
                }
                className={`rounded-full border px-3 py-2 text-xs font-black transition ${
                  active
                    ? "border-blue-400 bg-blue-500/20 text-blue-100"
                    : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                }`}
              >
                {ROUND_LABELS[
                  round.roundKey
                ] ?? round.roundKey}
                <span className="ml-1 text-[10px] opacity-70">
                  {made}/{roundGames.length}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div key={activeRound} className="space-y-3 [touch-action:pan-y_pinch-zoom] motion-safe:animate-[bracket-round-enter_160ms_ease-out]">
        {activeGames.map((game) => {
          const sourceA =
            resolveSource(
              game.sourceATeamId,
              game.sourceAGameId,
              game.sourceASeed,
            );

          const sourceB =
            resolveSource(
              game.sourceBTeamId,
              game.sourceBGameId,
              game.sourceBSeed,
            );

          return (
            <article
              key={game.id}
              className="overflow-hidden rounded-2xl border border-slate-700 bg-slate-900/90"
            >
              <div className="flex items-center justify-between border-b border-slate-700/80 px-3 py-2">
                <span className="text-[10px] font-black uppercase tracking-[0.15em] text-slate-500">
                  {game.gameKey}
                </span>

                {savingGameKey ===
                game.gameKey ? (
                  <span className="text-[10px] font-black uppercase tracking-wide text-blue-300">
                    Saving…
                  </span>
                ) : picks[
                    game.gameKey
                  ] ? (
                  <span className="text-[10px] font-black uppercase tracking-wide text-emerald-300">
                    Picked
                  </span>
                ) : null}
              </div>

              <div className="divide-y divide-slate-700/80">
                <TeamChoice
                  game={game}
                  source={sourceA}
                />
                <TeamChoice
                  game={game}
                  source={sourceB}
                />
              </div>

              {game.roundKey === "championship" ? (
                <div data-round-swipe-ignore className="border-t border-slate-700/80 bg-slate-950/40 px-3 py-3">
                  {championshipTiebreaker.readOnly ? <div><p className="text-xs font-black uppercase tracking-[0.14em] text-blue-300">Championship tiebreaker</p><p className="mt-1 text-lg font-bold">{championshipTiebreaker.value === "" ? "No prediction" : `${championshipTiebreaker.value} points`}</p></div> : <label className="block">
                    <span className="text-xs font-black uppercase tracking-[0.14em] text-blue-300">{championshipTiebreaker.decidesRank ? "Championship tiebreaker" : "Championship total points"} (optional)</span>
                    <span className="mt-1 block text-xs text-slate-400">Predict the combined final points scored by both teams.{championshipTiebreaker.decidesRank && " If brackets finish with equal points, the closest prediction wins."}</span>
                    <div className="mt-2 flex items-center gap-2">
                      <input type="number" min="0" max="999" inputMode="numeric" value={championshipTiebreaker.value} disabled={championshipTiebreaker.disabled} onChange={(event) => championshipTiebreaker.onChange(event.target.value)} className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-center text-base font-black text-white outline-none transition focus:border-blue-400" placeholder="0" aria-label="Championship Total Points" />
                      <button type="button" disabled={championshipTiebreaker.disabled || championshipTiebreaker.saving} onClick={championshipTiebreaker.onSave} className="rounded-lg bg-blue-500 px-3 py-2 text-xs font-black text-white transition hover:bg-blue-400 disabled:cursor-not-allowed disabled:opacity-50">
                        {championshipTiebreaker.saving ? "Saving…" : "Save"}
                      </button>
                    </div>
                  </label>}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </div>
  );
}
