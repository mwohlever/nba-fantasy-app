/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const { analyzeCompetitionScenarios } = require('../lib/bracket/competitionScenarios.ts');
const { scoreBracket } = require('../lib/bracket/scoring.ts');
const { resolveBracketGame } = require('../lib/bracket/topology.ts');
const { competitionStory } = require('../lib/bracket/competitionStory.ts');
const sim = require('../lib/bracket/simulation.ts');

const topology = sim.simulationTopology;
const scenario = (name) => {
  const fixture = sim.loadSimulationPreset(name);
  const read = (state = fixture.state, preLock = false) =>
    sim.simulationResponse(state, fixture.gameId, { entryId: fixture.entryId }, preLock);
  return { ...fixture, read, data: read() };
};
const exact = (entries, results = {}, gameId = 'r1-1', officialTotal = null) =>
  analyzeCompetitionScenarios({ topology, results, entries, subjectId: entries[0].id, gameId, officialTotal });

test('enumerates all 2,048 legal CFP paths and agrees with canonical scoring and points ranks', () => {
  const entries = sim.simulationEntriesFor(sim.loadSimulationPreset('standard').state);
  entries[0] = { ...entries[0], picks: { 'r1-1': 'sim-team-8' }, rules: { ...entries[0].rules, first_round: 2.1 } };
  entries[2].rules = { first_round: 3.1, quarterfinal: 10.1, semifinal: 20, championship: 60 };
  const analyze = exact(entries);
  const outcomeRanks = entries.map(() => []);
  const results = {};
  let paths = 0;
  function visit(index) {
    const game = topology.games[index];
    if (!game) {
      const scores = entries.map(entry => scoreBracket(topology, entry.picks, results, entry.rules).pointsEarned);
      scores.forEach((score, i) => outcomeRanks[i].push(scores.filter(other => other > score).length + 1));
      paths++;
      return;
    }
    for (const team of resolveBracketGame(topology, game.id, results).teamIds) {
      results[game.id] = team;
      visit(index + 1);
    }
    delete results[game.id];
  }
  visit(0);
  assert.equal(paths, 2048);
  assert.equal(analyze.current.paths, paths);
  assert.equal(analyze.comparison.outcomes[0].paths, 1024);
  assert.equal(analyze.comparison.outcomes[1].paths, 1024);
  assert.deepEqual(analyze.current.entries.map(row => [row.bestRank, row.worstRank]),
    outcomeRanks.map(ranks => [Math.min(...ranks), Math.max(...ranks)]));
  assert.deepEqual(exact(entries), analyze);
  assert.equal(analyzeCompetitionScenarios({ topology, results: {}, entries, subjectId: 1, gameId: 'r1-1', maxRemainingGames: 10 }), null);
  assert.ok(analyze.current.headToHead.some(row => row.canLead && row.canTrail));
});

test('qualifies necessary game outcomes, new elimination, and clinches without repeating an existing clinch', () => {
  const rival = scenario('exact-rival');
  assert.match(competitionStory(rival.data).headline, /would eliminate Alex/);
  const self = scenario('exact-self');
  assert.equal(self.data.competitionScenarios.comparison.outcomes.filter(outcome =>
    outcome.entries.find(row => row.entryId === self.entryId).requiresThisWinner).length, 1);
  assert.match(competitionStory(self.data).headline, /needs Harbor Bears/);
  assert.match(competitionStory(scenario('exact-clinch').data).headline, /can clinch first/);
  const clinched = scenario('exact-clinched');
  assert.match(competitionStory(clinched.data).current, /has clinched first/);
  assert.ok(clinched.data.competitionScenarios.comparison.outcomes.every(outcome =>
    !outcome.entries.find(row => row.entryId === clinched.entryId).newlyClinchedOutright));
});

test('unknown championship score keeps tiebreaker paths conditional and corrections use frozen predictions', () => {
  const tie = scenario('exact-tiebreak');
  const [alex, jordan, casey, missing] = tie.data.competitionScenarios.current.entries;
  assert.ok([alex, jordan, casey, missing].every(row => row.clinchedShareOnPoints && row.onlyTieOnPoints));
  assert.ok([alex, jordan, casey].every(row => row.canWinOutright && !row.clinchedOutright));
  assert.ok(missing.eliminated);
  assert.match(competitionStory(tie.data).headline, /championship score can decide first/);
  const final = scenario('exact-correction');
  assert.ok(final.data.competitionScenarios.current.entries[0].clinchedOutright);
  const corrected = final.read(sim.correctSimulationChampionshipTotal(final.state, 56));
  assert.equal(corrected.game.officialWinner, final.data.game.officialWinner);
  assert.ok(corrected.competitionScenarios.current.entries[1].clinchedOutright);
  assert.equal(corrected.analysis.finalStandings[0].entryId, 2);
  const shared = final.read(sim.correctSimulationChampionshipTotal(final.state, 50));
  assert.ok(shared.competitionScenarios.current.entries[0].clinchedShare);
  assert.equal(shared.competitionScenarios.current.entries[0].clinchedOutright, false);
});

test('a champion loss can preserve or end contention, and historical comparisons ignore unrelated future finals', () => {
  assert.match(competitionStory(scenario('exact-champion-alive').data).headline, /first place is still possible/);
  assert.match(competitionStory(scenario('exact-champion-out').data).current, /out of first-place contention/);
  const fixture = scenario('exact-correction');
  const entries = sim.simulationEntriesFor(fixture.state);
  const early = { 'r1-1': fixture.state.results['r1-1'] };
  const before = exact(entries, early);
  const after = exact(entries, fixture.state.results);
  assert.deepEqual(after.comparison, before.comparison);
  assert.equal(after.current.paths, 1);
  assert.equal(after.comparison.overall.paths, 2048);
});

test('live or provider-final simulator state does not change scenario paths; private and managed entries are scoped', () => {
  const fixture = scenario('exact-multiple');
  const before = fixture.data.competitionScenarios;
  const teamId = resolveBracketGame(topology, fixture.gameId, fixture.state.results).teamIds[0];
  for (const phase of ['live', 'provider_final']) {
    assert.deepEqual(fixture.read(sim.transitionSimulation(fixture.state, fixture.gameId, phase, teamId)).competitionScenarios, before);
  }
  assert.equal(fixture.read(fixture.state, true).competitionScenarios, null);
  assert.equal(competitionStory({ ...fixture.data, poolState: 'freezing' }), null);
  assert.equal(fixture.data.subjects.filter(subject => subject.entrantId === 'sim-entrant-1').length, 2);
  assert.ok(before.current.entries.some(row => row.entryId === 5));
});

test('a guaranteed tiebreaker edge stays conditional until an official championship score exists', () => {
  const fixture = scenario('exact-tiebreak');
  const entries = sim.simulationEntriesFor(fixture.state).map((entry, index) => ({
    ...entry, frozenPrediction: index === 0 ? 44 : null,
  }));
  const pending = exact(entries, fixture.state.results, 'champ').current.entries[0];
  assert.ok(pending.clinchedShareOnPoints && pending.clinchedOutrightWithRecordedScore);
  assert.equal(pending.clinchedOutright, false);
  const settled = exact(entries, { ...fixture.state.results, champ: 'sim-team-2' }, 'champ', 55);
  assert.equal(settled.current.entries[0].clinchedOutright, true);
});

test('upcoming games share one exact traversal and retain single-game scenario results', () => {
  const fixture = scenario('exact-rival');
  const { analyzeUpcomingCompetitionScenarios } = require('../lib/bracket/competitionScenarios.ts');
  const entries = sim.simulationEntriesFor(fixture.state);
  const context = { topology, entries, results: fixture.state.results, subjectId: entries[0].id };
  const ids = ['r1-1', 'sf-1', 'r1-3'];
  const batch = analyzeUpcomingCompetitionScenarios(context, ids);
  assert.equal(batch.has('r1-1'), false);
  for (const id of ids.slice(1)) assert.deepEqual(batch.get(id), exact(entries, context.results, id));
});

test('watch order emphasizes live bracket stakes, ignores quiet games, and keeps confirmed games out', () => {
  const fixture = scenario('exact-clinch');
  const list = (state, preLock = false) => sim.simulationWatch(state, fixture.entryId, preLock).games;
  const [first] = list(fixture.state);
  assert.equal(first.gameId, fixture.gameId);
  assert.match(first.headline, /can clinch/);
  assert.doesNotMatch(JSON.stringify(list(fixture.state, true)), /clinch|rival|first place/);
  const live = sim.transitionSimulation(fixture.state, fixture.gameId, 'live', 'sim-team-5');
  assert.equal(list(live)[0].status, 'live');
  assert.match(list(live)[0].explanation, /would clinch/);
  const pending = sim.transitionSimulation(live, fixture.gameId, 'provider_final', 'sim-team-5');
  assert.equal(list(pending)[0].status, 'updating');
  assert.match(list(pending)[0].explanation, /would clinch/);
  const final = sim.transitionSimulation(pending, fixture.gameId, 'official_final', 'sim-team-5');
  assert.deepEqual(list(final), []);
  assert.deepEqual(sim.simulationWatch(sim.loadSimulationPreset('quiet').state, 1, false).games, []);
  const upset = sim.loadSimulationPreset('watch-upset');
  assert.ok(sim.simulationWatch(upset.state, upset.entryId, false).games.some(game => /stands alone/.test(game.headline)));
  const preLock = sim.simulationWatch(sim.initialSimulationState(), 1, true).games;
  assert.ok(preLock.length > 0 && preLock.length <= 3);
  assert.ok(preLock.every(game => game.gameId.startsWith('r1-') && game.participants.every(row => row.seed)));
  assert.doesNotMatch(JSON.stringify(preLock), /earlier results|winning this round/);
});

test('Insights distinguishes strategic outcomes from original picks and keeps Competition independent', () => {
  const fixture = scenario('exact-champion-alive');
  const personal = sim.simulationInsights(fixture.state, fixture.entryId, false, 'participant');
  assert.ok(personal.participant.guide.some(game => game.original === 'Forest Owls' && game.preferred?.team === 'Mountain Bulls'));
  const group = sim.simulationInsights(fixture.state, fixture.entryId, false, 'competition');
  assert.deepEqual(group.competition, sim.simulationInsights(fixture.state, 2, false, 'competition').competition);
  assert.match(group.competition.stories[0].detail, /first-place hopes/);
  assert.equal(sim.simulationInsights(fixture.state, fixture.entryId, true, 'competition').competition, null);

  const completed = scenario('exact-correction');
  const final = sim.simulationInsights(completed.state, completed.entryId, false, 'competition');
  assert.equal(final.competition.final.points, 280);
  assert.deepEqual(final.competition.final.leaders, ['Alex']);
});

test('Insights combines contrarian patterns, keeps favorite picks distinct, and surfaces indirect stakes', () => {
  const overview = (preset, perspective, preLock = false) => {
    const { state, entryId } = sim.loadSimulationPreset(preset);
    return sim.simulationInsights(state, entryId, preLock, perspective);
  };
  const contrasting = overview('story-contrast', 'competition').competition;
  assert.equal(contrasting.stories.filter(story => story.headline.includes('first round')).length, 1);
  assert.match(contrasting.stories.find(story => story.key.startsWith('contrarian')).detail, /4 of 4 games/);
  assert.equal(contrasting.stories.filter(story => story.headline.includes('reach the final')).length, 1);
  assert.equal(contrasting.championshipSummary, 'All 4 brackets picked different champions.');

  const finalists = overview('story-finalists', 'competition').competition;
  assert.equal(finalists.championshipSummary, 'Every bracket picked Harbor Bears to win it all.');
  const unique = finalists.stories.find(story => story.headline.includes('Casey alone picked Lake Lions'));
  assert.match(unique.headline, /reach the championship/);
  assert.equal(unique.gameId, undefined);
  const similar = overview('story-lookalikes', 'competition').competition.stories.find(story => story.key.startsWith('similar'));
  assert.match(similar.detail, /10 of the 11.*different champions/);

  const indirect = overview('story-indirect', 'participant').participant.guide.find(game => game.gameId === 'qf-1');
  assert.equal(indirect.originalInMatchup, false);
  assert.deepEqual(indirect.interests, []);
  assert.equal(indirect.preferred.team, 'Lake Lions');
  assert.match(indirect.groupNote, /Taylor 60 possible points/);
  assert.ok(overview('story-indirect', 'participant', true).participant.guide.every(game => !game.groupNote && !game.preferred));
  assert.deepEqual(overview('quiet', 'participant').participant.guide, []);
  assert.ok(overview('exact-tiebreak', 'competition').competition.stories.some(story => /championship score could decide first/.test(story.headline)));
});

test('Games to Watch stays in the earliest unfinished round, even when a later matchup is resolved', () => {
  const fixture = sim.loadSimulationPreset('standard');
  let state = fixture.state;
  const first = topology.games.filter(game => game.roundKey === 'first_round');
  const winner = resolveBracketGame(topology, first[0].id, state.results).teamIds[0];
  state = sim.transitionSimulation(state, first[0].id, 'official_final', winner);
  const recommendations = sim.simulationWatch(state, fixture.entryId, false).games;
  assert.ok(recommendations.every(game => game.gameId.startsWith('r1-')));
  for (const game of first.slice(1)) {
    state = sim.transitionSimulation(state, game.id, 'official_final', resolveBracketGame(topology, game.id, state.results).teamIds[0]);
  }
  assert.ok(sim.simulationWatch(state, fixture.entryId, false).games.every(game => game.gameId.startsWith('qf-')));
});

test('elimination evidence identifies a guaranteed higher scoring rival across all legal paths', () => {
  const fixture = sim.loadSimulationPreset('standard');
  const entry = sim.simulationEntriesFor(fixture.state)[0];
  const game = topology.games[0];
  const [a, b] = resolveBracketGame(topology, game.id, {}).teamIds;
  const entries = [
    { ...entry, id: 1, picks: { [game.id]: a } },
    { ...entry, id: 2, picks: { [game.id]: b } },
  ];
  const summary = exact(entries, { [game.id]: a }, game.id).current;
  const eliminated = summary.entries.find(row => row.entryId === 2);
  assert.equal(eliminated.eliminated, true);
  assert.deepEqual(eliminated.guaranteedAhead, [1]);
  assert.equal(eliminated.minimumPointsBehindFirst, entry.rules[game.roundKey]);
});

test("the same elimination proof appears in Competition, participant outlook and Game Center", () => {
  const fixture = sim.loadSimulationPreset("standard");
  const entries = sim.simulationEntriesFor(fixture.state);
  const game = topology.games[0];
  const [a, b] = resolveBracketGame(topology, game.id, {}).teamIds;
  const left = { ...entries[0], id: 1, picks: { [game.id]: a } };
  const right = { ...entries[1], id: 2, picks: { [game.id]: b }, rules: left.rules };
  const scenarios = exact([left, right], { [game.id]: a }, game.id);
  const row = scenarios.current.entries.find(row => row.entryId === 2);
  const { competitionStandingReason } = require("../lib/bracket/competitionExplanation.ts");
  const name = id => id === 1 ? "Alex" : "Taylor";
  assert.equal(competitionStandingReason(row, name), "Alex has a 10-point lead with all remaining scoring picks matching.");
  const before = exact([left, right], {}, game.id);
  const losing = before.comparison.outcomes.find(branch => branch.teamId === a).entries.find(row => row.entryId === 2);
  assert.equal(losing.newlyEliminated, true);
  assert.equal(competitionStandingReason(losing, name, true), "Alex would have a 10-point lead with all remaining scoring picks matching.");
  const after = exact([left, right], { [game.id]: a }, topology.games[1].id);
  assert.ok(after.comparison.outcomes.every(branch => !branch.entries.find(row => row.entryId === 2).newlyEliminated));
});

test("Game Center and both Insights perspectives share current elimination evidence and required outcomes", () => {
  const fixture = scenario("exact-champion-out");
  const story = competitionStory(fixture.data);
  const participant = sim.simulationInsights(fixture.state, fixture.entryId, false, "participant").participant;
  const group = sim.simulationInsights(fixture.state, fixture.entryId, false, "competition").competition;
  const row = group.race.find(entry => entry.label === fixture.data.subject.entrantName);
  assert.ok(story.currentReason);
  assert.equal(story.currentReason, participant.outlookReason);
  assert.equal(row.reason, participant.outlookReason);
  assert.equal(competitionStory(fixture.read(fixture.state, true)), null);

  const initial = scenario("exact-self");
  const data = initial.data.competitionScenarios;
  for (const branch of data.comparison.outcomes) for (const entry of branch.entries) {
    if (entry.requiresThisWinner) {
      assert.equal(data.current.entries.find(row => row.entryId === entry.entryId).necessaryWinners[initial.gameId], branch.teamId);
    }
  }
});

test('tiebreaker terminology distinguishes a possible sole winner from a shared first place', () => {
  const { canWinViaTiebreaker, competitionStandingReason } = require('../lib/bracket/competitionExplanation.ts');
  const explanation = 'Cannot finish alone in 1st on bracket points, but can still win through the championship tiebreaker.';
  const fixture = sim.loadSimulationPreset('probability-shared');
  const sole = sim.simulationResponse(fixture.state, fixture.gameId, { entryId: 3 });
  const shared = sim.simulationResponse(fixture.state, fixture.gameId, { entryId: 1 });
  const soleStanding = sole.competitionScenarios.current.entries.find(row => row.entryId === 3);
  const sharedStanding = shared.competitionScenarios.current.entries.find(row => row.entryId === 1);
  assert.equal(canWinViaTiebreaker(soleStanding), true);
  assert.equal(canWinViaTiebreaker(sharedStanding), false);
  assert.equal(competitionStandingReason(soleStanding, String), explanation);
  assert.equal(competitionStandingReason(sharedStanding, String), 'First place can only be shared after tiebreakers are applied.');
  assert.match(competitionStory(sole).current, /can win via tiebreaker/);
  assert.equal(competitionStory(sole).currentReason, explanation);
  assert.equal(competitionStory(shared).currentReason, 'First place can only be shared after tiebreakers are applied.');
  const competition = sim.simulationInsights(fixture.state, 3, false, 'competition').competition;
  const individual = sim.simulationInsights(fixture.state, 3, false, 'participant').participant;
  assert.equal(competition.race.find(row => row.entryId === 3).outlook, 'Can win via tiebreaker');
  assert.equal(individual.outlook, 'Can win via tiebreaker');
  assert.equal(individual.outlookReason, explanation);
  assert.ok(sim.simulationWatch(fixture.state, 3, false).games.some(game => game.explanation === explanation));
  assert.ok(sim.simulationWatch(fixture.state, 1, false).games.some(game => game.explanation === 'First place can only be shared after tiebreakers are applied.'));
});
