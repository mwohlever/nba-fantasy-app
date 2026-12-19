/* eslint-disable @typescript-eslint/no-require-imports */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const ts = require("typescript");

require.extensions[".ts"] = function compile(module, filename) {
  module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText, filename);
};

const { getGroupSwitchDestination } = require("../lib/groups/navigation.ts");

const targetHome = "/groups/test-group";

function destination(pathname, search, options = {}) {
  return getGroupSwitchDestination({
    pathname,
    search,
    targetGroupSlug: "test-group",
    enabledSports: options.enabledSports ?? ["nba", "nfl", "golf", "ncaa", "nba-skins"],
    canAdministerGroup: options.canAdministerGroup ?? false,
    isSuperAdmin: options.isSuperAdmin ?? false,
  });
}

test("NCAA Home and standings are preserved only when NCAA is enabled", () => {
  assert.equal(destination("/ncaa-pickem", "", { enabledSports: ["ncaa"] }), "/ncaa-pickem");
  assert.equal(destination("/ncaa-pickem/standings", "", { enabledSports: ["ncaa"] }), "/ncaa-pickem/standings");
  assert.equal(destination("/ncaa-pickem/standings", "", { enabledSports: ["nba"] }), targetHome);
});

test("shared fantasy routes preserve NBA, NFL, and Golf only when enabled", () => {
  for (const pathname of ["/home", "/standings", "/player-history", "/lineups/draft", "/lineups/scores"]) {
    for (const sport of ["nba", "nfl", "golf"]) {
      assert.equal(destination(pathname, `?sport=${sport}`, { enabledSports: [sport] }), `${pathname}?sport=${sport}`);
      assert.equal(destination(pathname, `?sport=${sport}`, { enabledSports: [] }), targetHome);
    }
  }
});

test("commissioner NCAA requires both permission and the enabled game", () => {
  assert.equal(destination("/admin/ncaa-pickem", "", { enabledSports: ["ncaa"], canAdministerGroup: true }), "/admin/ncaa-pickem");
  assert.equal(destination("/admin/ncaa-pickem", "", { enabledSports: ["ncaa"], canAdministerGroup: false }), targetHome);
  assert.equal(destination("/admin/ncaa-pickem", "", { enabledSports: ["nba"], canAdministerGroup: true }), targetHome);
});

test("notification pages require permission and their selected sport", () => {
  assert.equal(destination("/admin/notification-templates", "?sport=nfl", { enabledSports: ["nfl"], canAdministerGroup: true }), "/admin/notification-templates?sport=nfl");
  assert.equal(destination("/admin/notification-history", "?sport=nfl", { enabledSports: ["nba"], canAdministerGroup: true }), targetHome);
  assert.equal(destination("/admin/notification-history", "?sport=nfl", { enabledSports: ["nfl"], canAdministerGroup: false }), targetHome);
});

test("resource-bearing, unknown, and unclassified routes fall back safely", () => {
  assert.equal(destination("/lineups/scores", "?sport=nba&slateId=167"), "/lineups/scores?sport=nba");
  assert.equal(destination("/lineups/scores", "?sport=nba&slateId=167&teamId=1"), targetHome);
  assert.equal(destination("/admin/slates/167", "?sport=nba", { canAdministerGroup: true }), targetHome);
  assert.equal(destination("/something-new", ""), targetHome);
});

test("switching from any Group Home opens the target Group Home", () => {
  assert.equal(destination("/groups/111", ""), targetHome);
  assert.equal(destination("/groups/old-group", "?sport=nfl"), targetHome);
});

test("Live Scores retain only enabled NCAA/NFL route context on Group switch", () => {
  assert.equal(destination('/live-scores', '?sport=nfl'), '/live-scores?sport=nfl');
  assert.equal(destination('/live-scores', '?sport=nfl', { enabledSports: ['ncaa'] }), targetHome);
  assert.equal(destination('/ncaa-pickem/scores', '?week=2'), '/ncaa-pickem/scores?week=2');
  assert.equal(destination('/ncaa-pickem/scores', '', { enabledSports: ['nfl'] }), targetHome);
  assert.equal(destination('/live-scores', '?sport=nfl&eventId=123'), targetHome);
});


test("NBA Skins Live remains in enabled destination Groups and drops historical seasons", () => {
  assert.match(destination('/nba-skins/live', '', { enabledSports: ['nba-skins'] }), /^\/nba-skins\/live\?date=\d{4}-\d{2}-\d{2}$/);
  assert.match(destination('/nba-skins/live', '?season=2025', { enabledSports: ['nba-skins'] }), /^\/nba-skins\/live\?date=\d{4}-\d{2}-\d{2}$/);
  assert.equal(destination('/nba-skins/live', '', { enabledSports: ['nba'] }), targetHome);
  assert.equal(destination('/nba-skins/live', '?groupId=old-group'), targetHome);
});

test('NBA Live Group switches preserve public event/date/tab and clear fantasy or historical context', () => {
  for (const mode of ['nba', 'nba-skins']) {
    const path = mode === 'nba' ? '/live-scores' : '/nba-skins/live';
    const query = `?${mode === 'nba' ? 'sport=nba&' : ''}date=2026-05-25&gameId=123&tab=pbp&slateId=9&season=2025&teamId=old`;
    assert.equal(destination(path, query, { enabledSports: [mode] }), `${path}?${mode === 'nba' ? 'sport=nba&' : ''}date=2026-05-25&gameId=123&tab=pbp`);
    assert.equal(destination(path, query, { enabledSports: [mode === 'nba' ? 'nba-skins' : 'nba'] }), targetHome);
    assert.equal(destination(path, query + '&leagueId=old'), targetHome);
    const direct = destination(path, `${mode === 'nba' ? '?sport=nba&' : '?'}gameId=123`);
    assert.equal(new URL(direct, 'http://test').searchParams.has('date'), false);
  }
});

test("Bracket Challenge switches Group without carrying contest or participant identifiers", () => {
  assert.equal(destination("/bracket-challenge/old/live", "?entryId=12&gameId=r1-1", { enabledSports: ["bracket-challenge"] }), "/bracket-challenge");
  assert.equal(destination("/bracket-challenge", "?contestId=old&entryId=12", { enabledSports: ["bracket-challenge"] }), "/bracket-challenge");
  assert.equal(destination("/bracket-challenge/old/insights", "", { enabledSports: ["nba"] }), targetHome);
});
