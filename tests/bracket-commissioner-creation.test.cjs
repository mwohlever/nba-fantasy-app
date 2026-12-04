/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const test = require("node:test");
const ts = require("typescript");

const previousLoad = Module._load;
const previousTs = require.extensions[".ts"];
require.extensions[".ts"] = (module, filename) => {
  module._compile(ts.transpile(readFileSync(filename, "utf8"), {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  }), filename);
};

let user, access;
const calls = [];
Module._load = function (name, ...args) {
  if (name === "@/lib/auth") return { getCurrentUser: async () => user };
  if (name === "@/lib/bracket/access") return { getBracketChallengeAccess: async () => access };
  if (name === "@/lib/supabaseAdmin") return { supabaseAdmin: { rpc: async (rpc, input) => {
    calls.push({ rpc, input });
    return { data: "created-contest", error: null };
  } } };
  return previousLoad.call(this, name, ...args);
};
const { POST } = require("../app/api/admin/bracket-challenge/route.ts");
const { getAdminMenuGroups } = require("../lib/adminMenu.ts");
Module._load = previousLoad;
require.extensions[".ts"] = previousTs;

const defaults = {
  leagueId: "league-a", mode: "shared", competitionId: 23, deadline: "2090-12-19T01:00:00Z",
  maxBrackets: 2, managed: true, roundPoints: { championship: 80 },
};
function create(changes = {}) {
  return POST(new Request("http://localhost/api/admin/bracket-challenge", {
    method: "POST", body: JSON.stringify({ ...defaults, ...changes }),
  }));
}

test("commissioner links retain NBA and NFL and give Bracket Challenge its own destination", () => {
  assert.equal(getAdminMenuGroups("bracket-challenge")[0].links[0].href, "/admin/bracket-challenge");
  for (const sport of ["nba", "nfl"]) assert.equal(getAdminMenuGroups(sport)[0].links[0].href, "/admin");
});

test("creation rejects anonymous users, members, stale Group context and non-super-admin tests", async () => {
  assert.equal((await create()).status, 401);
  user = { id: "admin-a", systemRole: "user" };
  access = { league: { id: "league-a" }, context: { canAdministerGroup: false } };
  assert.equal((await create()).status, 403);
  access.context.canAdministerGroup = true;
  assert.equal((await create({ leagueId: "other-group" })).status, 409);
  assert.equal((await create({ mode: "test", testName: "Practice" })).status, 403);
  assert.equal((await create({ deadline: "2090-12-19T01:00" })).status, 400);
  assert.equal(calls.length, 0);
});

test("commissioner creates a contest on the selected shared competition; super-admin creates a separate test", async () => {
  user = { id: "admin-a", systemRole: "user" };
  access = { league: { id: "league-a" }, context: { canAdministerGroup: true } };
  const response = await create();
  assert.equal(response.status, 201);
  assert.equal((await response.json()).contestId, "created-contest");
  assert.equal(calls.at(-1).input.p_league_id, "league-a");
  assert.equal(calls.at(-1).input.p_user_id, "admin-a");
  assert.equal(calls.at(-1).input.p_competition_id, 23);
  assert.equal(calls.at(-1).input.p_test_name, null);
  user.systemRole = "super_admin";
  assert.equal((await create({ mode: "test", testName: "Practice" })).status, 201);
  assert.equal(calls.at(-1).input.p_competition_id, null);
  assert.equal(calls.at(-1).input.p_test_name, "Practice");
});
