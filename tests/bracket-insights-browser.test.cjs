/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const test = require("node:test");

const modulePath = process.env.FOOTBALL_BROWSER_MODULE;
const base = process.env.BRACKET_DEV_BROWSER_URL;
const options = { skip: !(modulePath && base) && "Set Chromium and Dev URL", timeout: 60000 };
const launch = () => require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });

test("simulator Insights exercises private, live, clinching, and final perspectives without network writes", options, async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const requests = [];
    await page.route("**/api/**", (route) => {
      requests.push(route.request().url());
      return route.fulfill({ status: 404 });
    });
    await page.goto(`${base}/dev/cfp-simulation`);
    const experience = page.getByLabel("Simulation experience", { exact: true });
    const lock = page.getByLabel("Simulation contest lock", { exact: true });
    const preset = page.getByLabel("Simulation scenario", { exact: true });
    await experience.selectOption("participant");
    const panel = page.getByRole("region", { name: "Bracket Insights" });
    await panel.getByRole("heading", { name: "Bracket outlook" }).waitFor();
    assert.ok(await panel.getByRole("article").count() < 4);
    await panel.getByRole("heading", { name: "Key Rooting Interests" }).waitFor();
    await lock.selectOption("before");
    assert.equal(await panel.getByLabel("Viewing bracket").locator("option").count(), 2);
    await panel.getByLabel("Viewing bracket").selectOption("bracket:sim-entrant-3:1");
    await panel.getByText("Lake Lions", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Competition", exact: true }).click();
    await panel.getByText("Group coverage opens at lock").waitFor();
    assert.equal(await panel.getByLabel("Viewing bracket").count(), 0);
    await lock.selectOption("after");
    await panel.getByRole("heading", { name: "Championship picks" }).waitFor();
    await preset.selectOption("story-finalists");
    await panel.getByRole("heading", { name: "Casey alone picked Lake Lions to reach the championship" }).waitFor();
    assert.equal(await panel.getByText("First place is still open.").count(), 0);
    await preset.selectOption("story-indirect");
    await panel.getByRole("button", { name: "By Participant", exact: true }).click();
    await panel.getByText(/That result would cost Taylor 60 possible points/).waitFor();
    await panel.getByRole("button", { name: "Competition", exact: true }).click();
    await preset.selectOption("exact-clinch");
    await panel.getByText(/would clinch first for Alex/).waitFor();
    await panel.getByRole("button", { name: "By Participant", exact: true }).click();
    await page.getByLabel("Simulation game state").selectOption("live");
    await panel.getByText(/Championship · Live/).waitFor();
    await preset.selectOption("exact-champion-alive");
    await panel.getByText(/Better for the standings: Mountain Bulls/).waitFor();
    await preset.selectOption("exact-correction");
    await panel.getByRole("button", { name: "Competition", exact: true }).click();
    await panel.getByRole("heading", { name: "Group winner" }).waitFor();
    assert.ok(await page.locator("body").evaluate((node) => node.scrollWidth <= innerWidth));
    assert.deepEqual(requests, []);
  } finally {
    await browser.close();
  }
});

test("contest Insights has five mobile tabs and keeps selected bracket in Game Center links", options, async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 780 }, isMobile: true, hasTouch: true });
    const contestId = "insights-fixture", groupId = "fixture-group";
    const context = { canAdministerGroup: false, isSuperAdmin: false, group: { id: groupId, name: "Test Group", slug: "fixture", isActive: true },
      membership: { id: "fixture-member", role: "member", isActive: true }, leagues: [{ id: "league", sportKey: "bracket_challenge", isEnabled: true, settings: {} }] };
    const subjects = ["Alex", "Nico"].map((entrantName, i) => ({
      entrantName, label: `${entrantName} · Bracket 1`, contestId, competitionId: 1, masterBracketId: `m${i}`, entrantId: `a${i}`,
      entryId: i + 1, bracketNumber: 1, snapshotStatus: "frozen", isAccountOwner: i === 0, isManagedByViewer: i === 1,
    }));
    await page.route("**/api/**", (route) => {
      const url = new URL(route.request().url());
      let json = {};
      if (url.pathname === "/api/groups/context") json = { context, groups: [] };
      if (url.pathname.endsWith("/implications")) {
        const competition = url.searchParams.get("overview") === "competition";
        if (competition) assert.equal(url.searchParams.has("entryId"), false);
        json = {
          contestId, groupId, subjects: competition ? [] : subjects, subject: competition ? null : subjects[Number(url.searchParams.get("entryId") ?? 1) - 1],
          poolState: "available", readiness: "available", contestLock: { locked: true },
          participant: competition ? null : { guide: [{ gameId: "r1-1", teams: ["A", "B"], round: "first_round", status: "scheduled", original: "A", originalInMatchup: true, interests: [] }], finalists: [] },
          competition: competition ? { total: 2, stories: [], champions: [{ team: "Georgia", count: 2 }], paths: [], clinched: [] } : null,
        };
      }
      return route.fulfill({ json }).catch(() => {});
    });
    await page.goto(`${base}/bracket-challenge/${contestId}/insights`);
    const panel = page.getByRole("region", { name: "Bracket Insights" });
    const nav = page.locator(".app-mobile-bottom-nav");
    await panel.getByLabel("Viewing bracket").selectOption("entry:2");
    const link = panel.getByRole("link", { name: /Game implications/ });
    await page.waitForURL(/entryId=2/);
    await panel.locator('a[href*="entryId=2"]').waitFor();
    assert.match(await link.getAttribute("href"), /gameId=r1-1&tab=implications&entryId=2/);
    assert.equal(await nav.getByRole("link").count(), 5);
    const dimensions = await nav.evaluate((element) => {
      const { top, bottom, height } = element.getBoundingClientRect();
      const viewportBottom = window.visualViewport.offsetTop + window.visualViewport.height;
      return { height, visibleHeight: Math.min(bottom, viewportBottom) - top };
    });
    assert.deepEqual(dimensions, { height: 89, visibleHeight: 71 });
    assert.deepEqual(await nav.locator(".app-mobile-nav-item").evaluateAll((rows) => [...new Set(rows.map((el) => el.getBoundingClientRect().height))]), [42]);
    assert.deepEqual(await nav.locator(".app-mobile-nav-label").evaluateAll((rows) => rows.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent)), []);
    await panel.getByRole("button", { name: "Competition", exact: true }).click();
    await panel.getByRole("heading", { name: "Championship picks" }).waitFor();
    await panel.getByRole("button", { name: "By Participant", exact: true }).click();
    assert.equal(await panel.getByLabel("Viewing bracket").inputValue(), "entry:2");
  } finally {
    await browser.close();
  }
});
