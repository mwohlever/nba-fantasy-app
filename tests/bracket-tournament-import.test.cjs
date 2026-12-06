/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const ts = require("typescript");

const previous = require.extensions[".ts"];
require.extensions[".ts"] = (module, file) => {
  module._compile(ts.transpile(fs.readFileSync(file, "utf8"), {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }), file);
};
const { buildCfpImport, readCfpSeedings } = require("../lib/bracket/tournamentImport.ts");
require.extensions[".ts"] = previous;

const directory = Array.from({ length: 12 }, (_, index) => {
  const id = String(index + 1);
  return { id, displayName: `Team ${id}`, abbreviation: null, logo: null };
});
const publication = { id: "22", type: "tournament", season: { year: 2026 }, date: "2026-12-06T08:00Z",
  ranks: directory.map((team, i) => ({ current: i + 1, team: { id: team.id } })) };
const teams = readCfpSeedings({ rankings: [publication] }, 2026, "2026-12-06", directory);

test("only the Selection Day tournament seedings can populate the field", () => {
  assert.equal(teams.length, 12);
  assert.equal(teams[11].providerTeamId, "12");
  for (const changed of [{ id: "21" }, { date: "2026-12-01" }, { ranks: publication.ranks.slice(0, 11) }]) {
    assert.deepEqual(readCfpSeedings({ rankings: [{ ...publication, ...changed }] }, 2026, "2026-12-06", directory), []);
  }
});

test("maps established team paths and championship while leaving placeholder paths and kickoff times for review", () => {
  const slots = [["r1", "first_round", [5, 12]], ["qf", "quarterfinal", [1]], ["sf", "semifinal", []], ["champ", "championship", []]]
    .map(([key, round, seeds]) => ({ key, round, seeds, site: "", eventId: null }));
  const event = (id, note, teamIds = [], timeConfirmed = true) => ({
    id, title: note, kickoff: "2027-01-01T05:00Z", notes: [note], timeConfirmed, teamIds,
  });
  const events = [
    event("101", "College Football Playoff First Round Game"),
    event("102", "College Football Playoff Quarterfinal at the Rose Bowl", ["1"], false),
    event("103", "College Football Playoff Semifinal at the Sugar Bowl"),
    event("104", "College Football Playoff National Championship"),
  ];
  const result = buildCfpImport(slots, teams, new Map(), events);
  assert.deepEqual(result.games.map(({ suggested }) => suggested?.id ?? null), [null, "102", null, "104"]);
  assert.equal(result.games[1].suggested.kickoff, null);
  assert.equal(result.games[0].candidates[0].id, "101");
  events[0].teamIds = ["12", "5"];
  assert.equal(buildCfpImport(slots, teams, new Map(), events).games[0].suggested.site, "Team 5");

  const conflict = buildCfpImport(slots, teams, new Map([[1, "2"]]), events);
  assert.match(conflict.issues[0], /Seed 1 differs/);
  assert.equal(conflict.games[1].suggested, null);
});
