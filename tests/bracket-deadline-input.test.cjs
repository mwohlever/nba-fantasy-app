/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const test = require("node:test");

test("CFP kickoff deadline round-trips through the admin's local time", () => {
  for (const [timezone, expected] of [
    ["America/New_York", "2026-12-18T20:00"],
    ["America/Los_Angeles", "2026-12-18T17:00"],
    ["UTC", "2026-12-19T01:00"],
  ]) {
    const actual = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { bracketDeadlineToLocalInput, bracketDeadlineFromLocalInput } from './lib/bracket/deadlineInput.ts';
      const local = bracketDeadlineToLocalInput('2026-12-19T01:00:00Z');
      console.log(JSON.stringify([local, bracketDeadlineFromLocalInput(local), bracketDeadlineFromLocalInput('')]));
    `], { env: { ...process.env, TZ: timezone }, encoding: "utf8" });
    assert.deepEqual(JSON.parse(actual), [expected, "2026-12-19T01:00:00.000Z", null]);
  }
});
