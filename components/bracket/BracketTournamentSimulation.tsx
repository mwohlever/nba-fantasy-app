"use client";

import { useCallback, useMemo, useState } from "react";
import ProbabilitySimulationPanel from "./ProbabilitySimulationPanel";
import BracketInsightsView from "./BracketInsightsView";
import type { InsightsPerspective } from "@/lib/bracket/insightsOverview";
import GamesToWatchPanel from "./GamesToWatchPanel";
import BracketGameCenter from "./BracketGameCenter";
import type { ImplicationsDataSource } from "./BracketGameImplications";
import type { ImplicationSubject } from "@/lib/bracket/gameImplications.server";
import { groupLiveScoreGames, type BracketGameCenterTab } from "@/lib/bracket/liveState";
import { correctSimulationChampionshipTotal, initialSimulationState, prepareSimulationMatchup, simulationMatchup, simulationResponse,
  simulationStandings, simulationWatch, simulationInsights, simulationTopology, simulationTeams, transitionSimulation, simulationPresets, loadSimulationPreset, type SimulationPhase, type SimulationRatingsState } from "@/lib/bracket/simulation";
import { resolveBracketGame } from "@/lib/bracket/topology";
import { AskBracketProvider } from "./assistant/AskBracketProvider";
import { simulationAssistantTransport, type SimulatorAssistantMode } from "./assistant/simulationTransport";
import type { AssistantPage } from "@/lib/bracket/assistant/presentation";

const round = (key: string) => key.replaceAll("_", " ");

export default function BracketTournamentSimulation({ genuineAvailable = false }: { genuineAvailable?: boolean }) {
  const [state, setState] = useState(initialSimulationState);
  const [previousProbabilityState, setPreviousProbabilityState] = useState<ReturnType<typeof initialSimulationState> | null>(null);
  const [gameId, setGameId] = useState("r1-1");
  const [entryId, setEntryId] = useState(1);
  const [tab, setTab] = useState<BracketGameCenterTab>("implications");
  const [contestLocked, setContestLocked] = useState(true);
  const [error, setError] = useState("");
  const [showGame, setShowGame] = useState(true);
  const [ratingsState, setRatingsState] = useState<SimulationRatingsState>("available");
  const selected = simulationTopology.games.find((game) => game.id === gameId)!;
  const legalTeams = resolveBracketGame(simulationTopology, gameId, state.results).teamIds;
  const ready = legalTeams.every(Boolean);
  const phase = state.phases[gameId] ?? "pregame";
  const data = simulationMatchup(state, gameId);
  const liveSections = groupLiveScoreGames(simulationTopology.games.map((game, index) => {
    const { matchup, provider } = simulationMatchup(state, game.id);
    return { ...game, ...matchup, scheduledAt: new Date(Date.UTC(2026, 11, 18 + index)).toISOString(),
      provider: provider ? { mappingState: "valid", game: provider } : { mappingState: "unmapped" } };
  }));
  const source = useMemo<ImplicationsDataSource>(() => ({
    version: `${state.revision}:${state.preset ?? "default"}:${contestLocked}:${ratingsState}`,
    list: async () => simulationResponse(state, undefined, undefined, !contestLocked),
    analyze: async (selection, selectedGameId) => simulationResponse(state, selectedGameId, selection, !contestLocked, true, ratingsState),
  }), [state, contestLocked, ratingsState]);
  const watch = useMemo(() => simulationWatch(state, entryId, !contestLocked, ratingsState), [state, entryId, contestLocked, ratingsState]);
  const isolatedSource = useMemo(() => ({ implications: source, detail: null }), [source]);
  const [demo, setDemo] = useState<"game" | "probability" | "home" | "standings" | "bracket" | InsightsPerspective>("game");
  const [assistantMode, setAssistantMode] = useState<SimulatorAssistantMode>("normal");
  const [genuineAi, setGenuineAi] = useState(false);
  const [assistantModel, setAssistantModel] = useState("gpt-6.1-terra");
  const [assistantEffort, setAssistantEffort] = useState("low");
  const [assistantEpoch, setAssistantEpoch] = useState(0);
  const [assistantEnabled, setAssistantEnabled] = useState(true);
  const [assistantGroup, setAssistantGroup] = useState("simulation-group");
  const [assistantContest, setAssistantContest] = useState("cfp-simulation");
  const assistantSource = useMemo(() => simulationAssistantTransport(state, contestLocked, ratingsState, assistantMode, genuineAi, assistantModel, assistantEffort), [state, contestLocked, ratingsState, assistantMode, genuineAi, assistantModel, assistantEffort]);
  const assistantPage: AssistantPage = demo === "game" ? showGame ? "game" : "live" : demo === "home" || demo === "standings" || demo === "bracket" ? demo : "insights";
  const assistantContext = assistantEnabled ? { groupId: assistantGroup, contestId: assistantContest, page: assistantPage,
    selection: { entryId, ...(assistantPage === "game" ? { game: gameId } : {}) } } : null;
  const assistantLink = (href: string) => {
    const query = new URL(href, window.location.origin).searchParams;
    const id = Number(query.get("ref")?.split(":")[1]);
    if (id > 0) setEntryId(id);
    const target = query.get("destination");
    if (target === "game" && query.get("game")) { setGameId(query.get("game")!); setShowGame(true); setTab("implications"); setDemo("game"); }
    else if (target === "bracket") setDemo("bracket");
    else setDemo("participant");
  };
  const insights = useMemo(() => demo === "participant" || demo === "competition" ? simulationInsights(state, entryId, !contestLocked, demo, ratingsState) : null,
    [state, entryId, contestLocked, demo, ratingsState]);
  const onSelectionChange = useCallback((subject: ImplicationSubject | null) => { if (subject?.entryId) setEntryId(subject.entryId); }, []);
  const changeState = (nextPhase: SimulationPhase, nextWinner?: string) => {
    try {
      const next = transitionSimulation(state, gameId, nextPhase, nextWinner);
      if (JSON.stringify(next.results) !== JSON.stringify(state.results)) setPreviousProbabilityState(state);
      setState(next); setError("");
    }
    catch (error) { setError(error instanceof Error ? error.message : "Unable to simulate this outcome."); }
  };
  const reset = () => { setAssistantEpoch((value) => value + 1); setPreviousProbabilityState(null); setRatingsState("available"); setState(initialSimulationState()); setGameId("r1-1"); setEntryId(1); setTab("implications"); setContestLocked(true); setError(""); setShowGame(true); };
  return <AskBracketProvider activeGroupId={assistantGroup} identityScope={`${assistantEpoch}:${genuineAi}:${assistantModel}:${assistantEffort}`} page={assistantContext} source={assistantSource} onLink={assistantLink} simulator genuinePreview={genuineAi}><main className="bracket-live-page min-h-screen bg-slate-950 px-3 py-5 pb-24 text-slate-100 sm:px-4 sm:py-6">
    <div className="mx-auto max-w-5xl space-y-4">
      <header className="flex items-center gap-3 rounded-2xl border border-slate-700 bg-slate-900 px-4 py-3"><img src="/logos/logo_all_sports.png" alt="111 Sports" className="h-10 w-10 object-contain" /><div className="min-w-0 flex-1"><h1 className="text-lg font-black">111 Sports · CFP Game Center</h1><p className="text-xs text-amber-300">SIMULATION — NOT REAL RESULTS</p></div></header>
      <nav aria-label="Simulation Bracket destinations" className="grid grid-cols-5 gap-1 text-xs font-semibold">{(["home", "standings", "bracket", "live", "insights"] as const).map((destination) => <button key={destination} type="button" className="min-h-11 rounded-lg border border-slate-700 px-1" onClick={() => { if (destination === "live") { setDemo("game"); setShowGame(false); } else if (destination === "insights") setDemo("competition"); else setDemo(destination); }}>{destination[0].toUpperCase() + destination.slice(1)}</button>)}</nav>
      <section aria-label="Simulation controls" className="space-y-3 rounded-xl border border-amber-400/30 bg-amber-400/5 p-3">
        <p className="text-xs text-amber-100">Fictional entrants and teams. Everything stays in this tab’s memory; reset or reload starts over.</p>
        <label className="block text-xs font-bold">Story scenario<select aria-label="Simulation scenario" value={state.preset ?? "default"} onChange={(event) => {
          const preset = loadSimulationPreset(event.target.value, state.revision); setState(preset.state); setGameId(preset.gameId); setEntryId(preset.entryId);
          setPreviousProbabilityState(null); if (event.target.value.startsWith("probability-")) setDemo("competition");
          setContestLocked(preset.contestLocked); setTab("implications"); setShowGame(true); setError("");
        }} className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-900 p-2 text-sm">{simulationPresets.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}</select></label>
        <p className="text-xs text-slate-300">{(state.preset === "standard" || state.preset === "watch-upset" || state.preset?.startsWith("exact-") || state.preset?.startsWith("story-") || state.preset?.startsWith("probability-")) ? "All entrants use 10 / 20 / 40 / 80 scoring." : "Some scenarios give Casey different frozen scoring to exercise snapshot handling."}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-xs font-bold">CFP game<select aria-label="Simulation game" value={gameId} onChange={(event) => { setGameId(event.target.value); setShowGame(true); setError(""); }} className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-900 p-2 text-sm">
            {simulationTopology.games.map((game) => <option key={game.id} value={game.id}>{round(game.roundKey)} · Game {game.gameOrder}</option>)}
          </select></label>
          <label className="text-xs font-bold">Game state<select aria-label="Simulation game state" value={phase} onChange={(event) => changeState(event.target.value as SimulationPhase)} className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-900 p-2 text-sm">
            <option value="pregame">Pregame</option><option value="live" disabled={!ready}>Live</option><option value="provider_final" disabled={!ready}>Provider final · not official</option><option value="official_final" disabled={!ready}>Official final · simulated</option>
          </select></label>
          <label className="text-xs font-bold">{phase === "live" ? "Simulated leader" : "Simulated winner"}<select aria-label="Simulation winner" value={state.winners[gameId] ?? legalTeams[0] ?? ""} disabled={!ready || phase === "pregame"} onChange={(event) => changeState(phase, event.target.value)} className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-900 p-2 text-sm disabled:opacity-50">
            {!ready ? <option value="">Participants TBD</option> : legalTeams.map((id) => <option key={id} value={id!}>{simulationTeams.find((team) => team.providerTeamId === id)?.displayName}</option>)}
          </select></label>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs"><label className="font-bold">Contest lock<select aria-label="Simulation contest lock" value={contestLocked ? "after" : "before"} onChange={(event) => setContestLocked(event.target.value === "after")} className="ml-2 rounded-lg border border-slate-600 bg-slate-900 p-2 text-sm"><option value="before">Before contest lock</option><option value="after">After contest lock</option></select></label>
          {!ready ? <button type="button" onClick={() => { setState(prepareSimulationMatchup(state, gameId, entryId)); setError(""); }} className="rounded-lg border border-amber-300/40 px-3 py-2 font-bold text-amber-100">Prepare legal feeder results from viewed picks</button> : null}
          <button type="button" onClick={reset} className="ml-auto rounded-lg border border-slate-600 px-3 py-2 font-bold">Reset simulation</button>
        </div>
        {gameId === "champ" && phase === "official_final" && (state.preset?.startsWith("exact-") || state.preset?.startsWith("probability-")) ? <label className="block text-xs font-bold">
          Official combined championship score<select aria-label="Official combined championship score" value={state.championshipTotal ?? 44}
            onChange={(event) => { setPreviousProbabilityState(state); setState(correctSimulationChampionshipTotal(state, Number(event.target.value))); }}
            className="ml-2 rounded-lg border border-slate-600 bg-slate-900 p-2 text-sm">
            {[44, 50, 56, 62, 68].map((total) => <option key={total}>{total}</option>)}
          </select>
        </label> : null}
        {!contestLocked && phase !== "pregame" ? <p className="text-xs text-amber-200">Privacy test: this simulated game state does not change the contest lock. Production uses its authoritative contest deadline and persisted state.</p> : null}
        {!ready ? <p className="text-xs text-amber-200">Finalize the earlier games to establish the participants, or use the feeder-results button. Future matchups remain conditional until then.</p> : null}
        {error ? <p role="alert" className="text-sm text-red-300">{error}</p> : null}
      </section>
      <details className="rounded-xl border border-slate-700 px-3 py-2 text-sm"><summary className="cursor-pointer font-semibold">Ask the Bracket preview controls</summary>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <label>Assistant availability <select aria-label="Simulation assistant availability" value={assistantEnabled ? "on" : "off"} onChange={(event) => setAssistantEnabled(event.target.value === "on")} className="ml-2 rounded-lg border border-slate-600 bg-slate-900 p-2"><option value="on">Enabled (fictional preview)</option><option value="off">Disabled</option></select></label>
          {genuineAvailable && <label>Assistant source <select aria-label="Simulation assistant source" value={genuineAi ? "genuine" : "free"} onChange={(event) => setGenuineAi(event.target.value === "genuine")} className="ml-2 rounded-lg border border-slate-600 bg-slate-900 p-2"><option value="free">Deterministic (free)</option><option value="genuine">Genuine AI (paid · local only)</option></select></label>}
          {genuineAi && <>
            <label>Model <select aria-label="Simulation assistant model" value={assistantModel} onChange={(event) => setAssistantModel(event.target.value)} className="ml-2 rounded-lg border border-slate-600 bg-slate-900 p-2"><option value="gpt-6-luna">GPT-6 Luna</option><option value="gpt-6.1-terra">GPT-6.1 Terra</option></select></label>
            <label>Reasoning <select aria-label="Simulation assistant reasoning" value={assistantEffort} onChange={(event) => setAssistantEffort(event.target.value)} className="ml-2 rounded-lg border border-slate-600 bg-slate-900 p-2"><option value="none">None (fastest)</option><option value="low">Low</option></select></label>
            <p className="text-xs text-amber-300 sm:col-span-2">Real API usage with fictional data only. Combined preview and comparison spending is capped at $0.35.</p>
          </>}
          <label>Response behavior <select aria-label="Simulation assistant response" value={assistantMode} onChange={(event) => setAssistantMode(event.target.value as SimulatorAssistantMode)} className="ml-2 rounded-lg border border-slate-600 bg-slate-900 p-2">{["normal", "slow", "error", "timeout", "budget"].map((mode) => <option key={mode}>{mode}</option>)}</select></label>
          <label>Group <select aria-label="Simulation assistant group" value={assistantGroup} onChange={(event) => setAssistantGroup(event.target.value)} className="ml-2 rounded-lg border border-slate-600 bg-slate-900 p-2"><option value="simulation-group">Simulation Group</option><option value="another-group">Another fictional Group</option></select></label>
          <label>Contest <select aria-label="Simulation assistant contest" value={assistantContest} onChange={(event) => setAssistantContest(event.target.value)} className="ml-2 rounded-lg border border-slate-600 bg-slate-900 p-2"><option value="cfp-simulation">CFP Simulator</option><option value="cfp-test-simulation">Another fictional contest</option></select></label>
        </div></details>
      <label className="block text-sm font-semibold">Simulation experience
        <select aria-label="Simulation experience" value={demo} onChange={(event) => setDemo(event.target.value as typeof demo)}
          className="mt-1 block min-h-11 w-full max-w-xs rounded-lg border border-slate-600 bg-slate-900 px-3">
          <option value="game">Game Center and Games to Watch</option><option value="home">Home</option><option value="standings">Standings</option><option value="bracket">Bracket</option>
          <option value="participant">Insights · By Participant</option>
          <option value="competition">Insights · Competition</option>
          <option value="probability">Chance to Win · Calculation preview</option>
        </select>
      </label>
      <label className="flex flex-wrap items-center gap-2 text-xs font-semibold">Probability ratings
        <select aria-label="Simulation probability ratings" value={ratingsState} onChange={(event) => setRatingsState(event.target.value as SimulationRatingsState)}
          className="rounded-lg border border-slate-600 bg-slate-900 p-2 text-sm">
          <option value="available">Fictional ratings available</option><option value="missing">Unavailable</option><option value="stale">Stale</option>
        </select>
      </label>
      {demo === "probability" ? <ProbabilitySimulationPanel state={state} gameId={gameId} contestLocked={contestLocked} previous={previousProbabilityState} ratingsState={ratingsState} /> : (demo === "participant" || demo === "competition") ? <BracketInsightsView perspective={demo} data={insights} onPerspective={setDemo} onSelect={onSelectionChange}
        onGame={(id) => {
          if (insights?.subject?.entryId) setEntryId(insights.subject.entryId);
          setGameId(id); setTab("implications"); setShowGame(true); setDemo("game");
        }} /> : demo === "standings" || demo === "bracket" || demo === "home" ? <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
        <h2 className="text-lg font-bold">{demo === "standings" ? "Standings" : demo === "bracket" ? "Bracket" : "CFP Simulator"}</h2>
        {demo === "standings" ? simulationStandings(state).map((entry) => <button key={entry.id} type="button" disabled={!contestLocked && ![1,3].includes(entry.id)} onClick={() => setEntryId(entry.id)} className="flex min-h-11 w-full justify-between border-b border-slate-700 py-2 text-sm"><span>{entry.label}</span><span>{contestLocked ? `${entry.pointsEarned} pts` : "Entered"}</span></button>) :
          demo === "bracket" ? <label className="block text-sm">Viewing bracket<select aria-label="Simulation bracket perspective" value={entryId} onChange={(event) => setEntryId(Number(event.target.value))} className="ml-2 rounded-lg bg-slate-800 p-2">{simulationStandings(state).filter((entry) => contestLocked || [1,3].includes(entry.id)).map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select></label> :
          <p className="text-sm text-slate-300">Explore your fictional competition and open Ask the Bracket from any destination.</p>}
        {demo === "home" && watch.games.length > 0 && <GamesToWatchPanel games={watch.games} subjects={watch.subjects} selected={watch.subject} onSelect={onSelectionChange} onOpen={(id) => { setGameId(id); setShowGame(true); setDemo("game"); }} />}
      </section> : <>
      {watch.games.length ? <GamesToWatchPanel games={watch.games} subjects={watch.subjects} selected={watch.subject} onSelect={onSelectionChange}
        onOpen={(id) => { setGameId(id); setTab("implications"); setShowGame(true); }} /> : null}
      {showGame ? <BracketGameCenter contestId="cfp-simulation" gameId={gameId} game={data.provider} matchup={data.matchup}
        gameLabel={`${round(selected.roundKey)} · Game ${selected.gameOrder} · Simulation`} tab={tab} onTabChange={setTab}
        selection={{ entryId }} selectionRequested onSelectionChange={onSelectionChange} isolatedSource={isolatedSource}
        onBack={() => setShowGame(false)} /> : <section className="space-y-4" aria-label="Simulation games">{liveSections.map((section) => <section key={section.key}><h2 className="mb-2 font-bold">{section.label}</h2><div className="grid gap-2 sm:grid-cols-2">{section.games.map((game) => <button type="button" key={game.id} onClick={() => { setGameId(game.id); setShowGame(true); }} className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-4 text-left font-bold">{round(game.roundKey)} · Game {game.gameOrder}</button>)}</div></section>)}</section>}
      </>}
      {contestLocked ? <section className="border-t border-slate-700 pt-3" aria-label="Simulated scoring"><h2 className="text-xs font-bold text-slate-400">Fictional contest · current points / points still possible</h2><div className="mt-2 grid gap-2 sm:grid-cols-4">{simulationStandings(state).map((entry) => <p key={entry.id} className="text-xs"><strong>{entry.label}</strong><br />{entry.pointsEarned} earned · {entry.pointsStillAvailable} still possible{entry.prediction != null ? <><br />Championship prediction {entry.prediction}</> : null}</p>)}</div></section> : null}
    </div>
  </main></AskBracketProvider>;
}
