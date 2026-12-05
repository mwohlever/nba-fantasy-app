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
const { matchBracketEvents } = require("../lib/bracket/eventDiscovery.ts");
const { cfpDiscoveryDateRange, normalizeCfpDiscoveryEvents } = require("../lib/providers/cfpEventDiscovery.server.ts");
require.extensions[".ts"] = previous;

const kickoff = "2027-01-01T22:00:00Z";
const slot = { key: "qf-1", kickoff, site: "Rose Bowl", teamIds: ["1", "2"], eventId: null };
const event = { id: "101", title: "Team Two at Team One", teamIds: ["2", "1"], notes: [], kickoff };

test("known team IDs and kickoff give confidence regardless of home/away order", () => {
  const result = matchBracketEvents([slot], [event, { ...event, id: "102", teamIds: ["1", "3"] }]);
  assert.equal(result.matches[slot.key].status, "confident");
  assert.deepEqual(result.matches[slot.key].candidates.map(({ eventId }) => eventId), ["101"]);
  assert.equal(result.events.length, 2, "other events remain available for manual review");
});

test("later-round placeholders can match by bowl notes and time without ESPN team IDs", () => {
  const [placeholder] = normalizeCfpDiscoveryEvents([{
    id: "101", date: kickoff, name: "TBD vs. TBD",
    competitions: [{ notes: [{ headline: "CFP Quarterfinal at the Rose Bowl Game" }] }],
  }]);
  assert.deepEqual(placeholder.teamIds, []);
  assert.equal(matchBracketEvents([{ ...slot, teamIds: [] }], [placeholder]).matches[slot.key].status, "confident");
  assert.equal(matchBracketEvents([{ ...slot, teamIds: [], site: "Fiesta Bowl" }], [placeholder]).matches[slot.key].status, "review");
});

test("ambiguity, shared recommendations and existing bindings cannot produce competing confident suggestions", () => {
  assert.equal(matchBracketEvents([slot], [event, { ...event, id: "102" }]).matches[slot.key].status, "review");
  const other = { ...slot, key: "qf-2" };
  const { matches } = matchBracketEvents([slot, other], [event]);
  assert.equal(matches[slot.key].status, "review");
  assert.equal(matches[other.key].status, "review");
  const bound = matchBracketEvents([{ ...slot, eventId: "101" }, other], [event]);
  assert.equal(bound.matches[other.key].status, "unavailable");
  assert.equal(bound.matches[slot.key].status, "confident");
});

test("configured dates span the year boundary and ambiguous provider IDs are suppressed", () => {
  assert.equal(cfpDiscoveryDateRange(["2026-12-19T01:00:00Z", null, "2027-01-26T02:00:00Z"]), "20261218-20270127");
  assert.equal(cfpDiscoveryDateRange([null]), null);
  assert.throws(() => cfpDiscoveryDateRange(["2026-08-01", kickoff]), /90 days/);
  assert.deepEqual(normalizeCfpDiscoveryEvents([{ id: "101", date: kickoff }, { id: "101" }]), []);
});
