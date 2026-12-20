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
    const indirectProof = panel.getByText(/That result would cost Taylor 60 possible points/);
    await indirectProof.waitFor({ state: "attached" });
    const indirectDisclosure = indirectProof.locator("xpath=ancestor::details[1]");
    if (await indirectDisclosure.count()) await indirectDisclosure.locator("summary").click();
    await indirectProof.waitFor();
    await panel.getByRole("button", { name: "Competition", exact: true }).click();
    await preset.selectOption("exact-clinch");
    await panel.getByText(/would clinch first for Alex/).waitFor();
    await panel.getByRole("button", { name: "By Participant", exact: true }).click();
    await page.getByLabel("Simulation game state").selectOption("live");
    await panel.getByText(/Championship · Live/).waitFor();
    await preset.selectOption("exact-champion-alive");
    await panel.getByText(/Better for the standings: Mountain Bulls/).waitFor();
    await preset.selectOption("exact-champion-out");
    const proof = "Jordan would finish ahead in every remaining outcome. 120 points from differing picks are gone.";
    await panel.getByText("Out of first-place contention", { exact: true }).waitFor();
    assert.equal(await panel.getByText(proof, { exact: true }).isVisible(), false);
    await panel.locator("details > summary").filter({ hasText: "Out of first-place contention" }).click();
    await panel.getByText(proof, { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Competition", exact: true }).click();
    const consolidated = panel.getByRole("list", { name: "Chance to Win participants" });
    await consolidated.waitFor();
    await consolidated.getByRole("listitem").filter({ hasText: "Alex" }).locator("summary").click();
    await consolidated.getByText(proof, { exact: true }).waitFor();
    await page.getByLabel("Simulation probability ratings").selectOption("missing");
    const race = panel.getByRole("list", { name: "Race for first participants" });
    await race.waitFor();
    const alex = race.getByRole("listitem").filter({ hasText: "Alex" });
    const casey = race.getByRole("listitem").filter({ hasText: "Casey" });
    const jordan = race.getByRole("listitem").filter({ has: page.getByText("At least a share on points", { exact: true }) });
    assert.equal(await race.locator("details[open]").count(), 0);
    assert.equal(await jordan.count(), 1);
    assert.equal(await jordan.locator("summary").count(), 0);
    await alex.locator("summary").click();
    await alex.getByText(proof, { exact: true }).waitFor();
    await casey.locator("summary").click();
    assert.equal(await race.locator("details[open]").count(), 2);
    await alex.locator("summary").click();
    assert.equal(await race.locator("details[open]").count(), 1);
    await page.getByLabel("Simulation probability ratings").selectOption("available");
    await experience.selectOption("game");
    const outlook = page.getByRole("region", { name: "Group outlook" });
    await outlook.waitFor();
    assert.equal(await outlook.getByText(proof, { exact: true }).isVisible(), false);
    await outlook.locator("summary").click();
    await outlook.getByText(proof, { exact: true }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Possible outcomes" }).locator("article").count(), 2);
    await preset.selectOption("exact-rival");
    const outcome = page.getByRole("region", { name: "Possible outcomes" }).locator("article").filter({ hasText: "River Rebels winning would eliminate Alex." });
    await outcome.locator("summary").waitFor();
    const outcomeProof = outcome.getByText(/Jordan would finish ahead in every remaining outcome/);
    assert.equal(await outcomeProof.isVisible(), false);
    await outcome.locator("summary").click();
    await outcomeProof.waitFor();
    await preset.selectOption("exact-champion-out");
    await outlook.getByText("You are out of first-place contention.", { exact: true }).waitFor();
    await lock.selectOption("before");
    await page.waitForFunction(() => !document.querySelector('[aria-label="Group outlook"]'));
    assert.equal(await page.getByText(proof, { exact: true }).count(), 0);
    await lock.selectOption("after");
    await experience.selectOption("participant");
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
          competition: competition ? { total: 2, hasResults: true, eliminated: 1, contenders: 1, race: [{ entryId: 1, label: "Alex", eliminated: true, outlook: "Out of first-place contention", reason: "Nico would finish ahead in every remaining outcome.", necessary: [] }, { entryId: 2, label: "Nico", eliminated: false, outlook: "Still in contention for first", reason: null, necessary: [] }], stories: [], champions: [{ team: "Georgia", count: 2 }], paths: [], clinched: [] } : null,
          probability: { defaultEntryId: 1, resultsVersion: "fixture", teamNames: {}, participants: [{ entryId: 1, label: "Alex" }, { entryId: 2, label: "Nico" }],
            forecast: { status: "available", paths: 2, modelVersion: "fixture", observedAt: "2026-12-19T01:00:00Z", conditional: [], entries: [
              { entryId: 1, outright: 0.3, shared: 0.2, firstOrShared: 0.5, expectedShare: 0.4 },
              { entryId: 2, outright: 0.5, shared: 0.2, firstOrShared: 0.7, expectedShare: 0.6 },
            ] } },
        };
      }
      return route.fulfill({ json }).catch(() => {});
    });
    await page.goto(`${base}/bracket-challenge/${contestId}/insights`);
    const panel = page.getByRole("region", { name: "Bracket Insights" });
    const nav = page.locator(".app-mobile-bottom-nav");
    await panel.getByRole("button", { name: "Competition", exact: true }).waitFor();
    await panel.getByRole("heading", { name: "Championship picks" }).waitFor();
    await panel.getByRole("button", { name: "By Participant", exact: true }).click();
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
    // Both mobile widths retain the standard height, font and a full label.
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 780 });
      const measured = await nav.getByRole("link", { name: "Standings", exact: true }).locator(".app-mobile-nav-label").evaluate(el => {
        const range = document.createRange(); range.selectNodeContents(el);
        const text = range.getBoundingClientRect(), label = el.getBoundingClientRect();
        const link = el.closest("a").getBoundingClientRect();
        return { font: getComputedStyle(el).fontSize, textWidth: text.width, labelWidth: label.width, linkWidth: link.width,
          height: link.height, fits: text.left >= link.left && text.right <= link.right && el.scrollWidth <= el.clientWidth };
      });
      assert.equal(measured.font, "12px");
      assert.equal(measured.height, 42);
      assert.equal(measured.fits, true);
      assert.deepEqual(await nav.locator(".app-mobile-nav-label").evaluateAll(rows => rows.filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent)), []);
      assert.ok(await nav.locator(".app-mobile-nav-label").evaluateAll(labels => {
        const textBoxes = labels.map(label => { const range = document.createRange(); range.selectNodeContents(label); return range.getBoundingClientRect(); });
        return labels.every(label => getComputedStyle(label).whiteSpace === "nowrap") &&
          textBoxes.every((box,index) => index === 0 || textBoxes[index-1].right <= box.left);
      }));

      assert.equal(await nav.evaluate(n => Math.min(n.getBoundingClientRect().bottom, visualViewport.height) - n.getBoundingClientRect().top), 71);
      console.log("Standings", width, measured);
    }
    await page.setViewportSize({ width: 320, height: 780 });

    await panel.getByRole("button", { name: "Competition", exact: true }).click();
    await panel.getByRole("heading", { name: "Championship picks" }).waitFor();
    const chance = panel.getByRole("region", { name: "Chance to Win" });
    await chance.waitFor();
    assert.equal(await panel.getByRole("heading", { name: "The race for first" }).count(), 0);
    await chance.getByRole("list", { name: "Chance to Win participants" }).locator("summary").filter({ hasText: "Alex" }).click();
    await chance.getByText("Nico would finish ahead in every remaining outcome.").waitFor();
    assert.match(await chance.locator("[aria-live]").innerText(), /Alex/);
    await chance.getByRole("list", { name: "Chance to Win participants" }).locator("summary").filter({ hasText: "Nico" }).click();
    assert.match(await chance.locator("[aria-live]").innerText(), /Nico/);
    assert.equal(await nav.getByRole("link").count(), 5);
    assert.deepEqual(await nav.evaluate((element) => {
      const { top, bottom, height } = element.getBoundingClientRect();
      return { height, visibleHeight: Math.min(bottom, window.visualViewport.offsetTop + window.visualViewport.height) - top };
    }), { height: 89, visibleHeight: 71 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await panel.getByRole("button", { name: "By Participant", exact: true }).click();
    assert.equal(await panel.getByLabel("Viewing bracket").inputValue(), "entry:2");
  } finally {
    await browser.close();
  }
});
