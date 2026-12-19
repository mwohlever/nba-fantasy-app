/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const originalResolve = Module._resolveFilename;
const originalLoad = Module._load;
Module._resolveFilename = function (request, parent, isMain, options) {
  return originalResolve.call(this, request.startsWith("@/") ? path.join(root, request.slice(2)) : request, parent, isMain, options);
};
require.extensions[".ts"] = function (module, filename) {
  module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename,
  }).outputText, filename);
};

let currentUser;
let challenge;
let entrant;
let savedName;
let updates;
let picks;
let createdEntrants;
let frozenEntries = [];

const db = {
  from(table) {
    if (table === "bracket_entries") return {
      select() {
        const filters = {};
        const query = { eq(key, value) { filters[key] = value; return query; },
          then(resolve) { return Promise.resolve({ data: frozenEntries.filter(row => row.contest_id === filters.contest_id && row.competition_id === filters.competition_id), error: null }).then(resolve); } };
        return query;
      },
    };
    if (table === "bracket_entrants") return {
      insert(row) {
        createdEntrants.push(row);
        return { select: () => ({
          single: async () => ({ data: { id: "new-entrant", ...row }, error: null }),
        }) };
      },
      select() {
        const filters = {};
        const chain = {
          eq(key, value) { filters[key] = value; return chain; },
          or(value) { filters.owner = value; return chain; },
          async maybeSingle() {
            const owned = entrant && filters.id === entrant.id && filters.is_active === true &&
              (entrant.account_user_id === currentUser?.id || entrant.managing_user_id === currentUser?.id);
            return { data: owned ? entrant : null, error: null };
          },
        };
        return chain;
      },
    };
    if (table === "bracket_master_brackets") return {
      update(patch) {
        const filters = {};
        const chain = {
          eq(key, value) { filters[key] = value; return chain; },
          select() { return chain; },
          async maybeSingle() {
            if (filters.competition_id !== 7 || filters.entrant_id !== entrant.id || filters.bracket_number !== 2) {
              return { data: null, error: null };
            }
            assert.deepEqual(Object.keys(patch).sort(), ["name", "updated_at"]);
            savedName = patch.name;
            updates++;
            return { data: { id: "master", name: savedName }, error: null };
          },
        };
        return chain;
      },
    };
    throw new Error(`Rename unexpectedly accessed ${table}`);
  },
};

Module._load = function (request, parent, isMain) {
  if (request === "next/server") return { NextResponse: { json: Response.json } };
  if (request === "@/lib/auth") return { getCurrentUser: async () => currentUser };
  if (request === "@/lib/bracket/challenge.server") return { getBracketChallengeDetail: async () => challenge };
  if (request === "@/lib/supabaseAdmin") return { supabaseAdmin: db };
  return originalLoad.call(this, request, parent, isMain);
};
const { GET, PATCH, POST } = require("../app/api/bracket-challenge/contests/[contestId]/master-bracket/route.ts");
Module._load = originalLoad;

function setup(kind) {
  currentUser = { id: "user" };
  challenge = { competition: { id: 7 }, contest: { maxBracketsPerEntrant: 3 } };
  entrant = { id: "entrant", entrant_kind: kind, is_active: true,
    account_user_id: kind === "account" ? "user" : null,
    managing_user_id: kind === "managed" ? "user" : null };
  savedName = null;
  updates = 0;
  createdEntrants = [];
  picks = { semifinal: "team-a" };
}

async function rename(name) {
  const request = new Request("http://localhost/api/bracket-challenge/contests/contest/master-bracket", {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "rename", entrantId: "entrant", bracketNumber: 2, name }),
  });
  const response = await PATCH(request, { params: Promise.resolve({ contestId: "contest" }) });
  return { status: response.status, body: await response.json() };
}

for (const kind of ["account", "managed"]) {
  test(`${kind} entrant rename uses the deployed PATCH payload without changing picks`, async () => {
    setup(kind);
    const before = structuredClone(picks);
    assert.deepEqual(await rename("  Chaos  "), { status: 200, body: { success: true, id: "master", name: "Chaos" } });
    assert.equal(savedName, "Chaos");
    assert.deepEqual(picks, before);
    assert.deepEqual(await rename("  "), { status: 200, body: { success: true, id: "master", name: null } });
    assert.equal(savedName, null);
    assert.equal(updates, 2);
  });
}

test("a different user cannot rename the entrant's bracket", async () => {
  setup("account");
  entrant.account_user_id = "someone-else";
  const result = await rename("Stolen");
  assert.equal(result.status, 400);
  assert.match(result.body.error, /cannot manage this entrant/i);
  assert.equal(updates, 0);
});

test("Group contest authorization runs before the rename update", async () => {
  setup("account");
  challenge = null;
  const result = await rename("Outside group");
  assert.equal(result.status, 404);
  assert.equal(updates, 0);
});

function addEntrant() {
  return POST(new Request("http://localhost/api/bracket-challenge/contests/contest/master-bracket", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "createManagedEntrant", displayName: "  New player  " }),
  }), { params: Promise.resolve({ contestId: "contest" }) });
}

test("setup and open contests allow creating a managed entrant without admitting a bracket", async () => {
  for (const status of ["setup", "open"]) {
    setup("account");
    Object.assign(challenge.contest, { status, lockAt: null, managedEntrantsAllowed: true });
    const response = await addEntrant();
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).entrant, { id: "new-entrant", kind: "managed", displayName: "New player" });
    assert.equal(createdEntrants.length, 1);
    assert.equal(createdEntrants[0].managing_user_id, "user");
  }
});

test("setup cannot add entrants after the deadline, when disabled, or without contest access", async () => {
  setup("account");
  Object.assign(challenge.contest, { status: "setup", lockAt: "2000-01-01T00:00:00Z", managedEntrantsAllowed: true });
  assert.equal((await addEntrant()).status, 400);
  Object.assign(challenge.contest, { lockAt: null, managedEntrantsAllowed: false });
  assert.equal((await addEntrant()).status, 400);
  challenge = null;
  assert.equal((await addEntrant()).status, 404);
  assert.deepEqual(createdEntrants, []);
});


test("locked bracket picker reads only ready entries in the active contest and defaults to the account bracket", async () => {
  setup("account");
  Object.assign(challenge.contest, { status: "locked", maxBracketsPerEntrant: 1 });
  frozenEntries = [1, 2, 3].map(id => ({
    id, contest_id: id === 3 ? "foreign" : "contest", competition_id: 7, entrant_id: String(id),
    master_bracket_id: "master-" + id, status: "locked", locked_at: "2026-12-19",
    picks_snapshot: { final: String(id) }, rules_snapshot: { scoring: { final: 80 } }, tiebreaker_value: id,
    bracket_master_brackets: { bracket_number: 1, name: null },
    bracket_entrants: { account_user_id: id === 1 ? "user" : "other", display_name: "Player " + id },
  }));
  const read = async (query = "") => {
    const response = await GET(new Request("http://localhost/master-bracket?" + query), { params: Promise.resolve({ contestId: "contest" }) });
    return { status: response.status, body: await response.json() };
  };
  const other = await read("entryId=2");
  assert.equal(other.body.masterBracket.readOnly, true);
  assert.equal(other.body.masterBracket.tiebreakerValue, 2);
  assert.deepEqual(other.body.subjects.map(row => row.label), ["Player 1", "Player 2"]);
  assert.deepEqual(other.body.masterBracket.picks, { final: "2" });
  assert.equal((await read("entryId=3")).body.contestEntry.id, 1);
  frozenEntries[1].picks_snapshot = null;
  assert.equal((await read("entryId=2")).status, 409);
  challenge.contest.status = "open";
  assert.equal((await read("entryId=2")).status, 403);
  challenge = null;
  assert.equal((await read("entryId=2")).status, 404);
});
