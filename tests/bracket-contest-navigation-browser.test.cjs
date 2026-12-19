/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const test = require("node:test");
const modulePath = process.env.FOOTBALL_BROWSER_MODULE;
const base = process.env.BRACKET_DEV_BROWSER_URL;

test("Bracket navigation restores validated contest context across sessions, sports and Groups", {
  skip: !(modulePath && base) && "Set Chromium and Dev URL",
  timeout: 120000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    const group = id => ({
      group: { id, slug: id, name: "Group " + id, isActive: true },
      membership: { id: "member-" + id, role: "member", isActive: true },
      leagues: ["bracket_challenge", "nba"].map(sportKey => ({ id: id + "-" + sportKey, sportKey, isEnabled: true, settings: {} })),
      canAdministerGroup: false, isSuperAdmin: false,
    });
    const groups = [group("a"), group("b")], available = groups.map(g => ({ ...g.group, role: "member" }));
    let active = groups[0], empty = false, oldOnly = false, delay = null;
    const item = (id, number, status, startsAt, tournamentStatus = "open") => ({
      competition: { id: number, season: 2026, name: id, sportKey: "college_football", formatKey: "cfp", status: tournamentStatus, startsAt, endsAt: null, gameCount: 11 },
      contest: { contestId: id, contestStatus: status, contestLockAt: null, maxBracketsPerEntrant: 1 },
      personalSummary: { totalBrackets: 0, completeBrackets: 0 },
    });
    const history = item("a-historical", 1, "final", "2026-01-01", "final");
    const official = item("a-official", 2, "locked", "2026-01-02");
    const alternate = item("a-alternate", 3, "open", "2027-01-01");
    const other = item("b-official", 4, "open", "2026-01-01");
    const list = () => empty ? [] : active.group.id === "b" ? [other] : oldOnly ? [history] : [history, alternate, official];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    async function intercept(page) {
      await page.route("**/api/**", async route => {
        const url = new URL(route.request().url());
        let body = { success: true };
        if (url.pathname === "/api/groups/active") active = groups.find(g => g.group.slug === route.request().postDataJSON().groupSlug);
        if (url.pathname === "/api/groups/context") body = { context: active, groups: available };
        if (url.pathname === "/api/me") body = { success: true, user: { id: "fixture-user", displayName: "Fixture", role: "player", teamId: 1 }, groupContext: active };
        if (url.pathname === "/api/bracket-challenge/competitions") {
          body = { group: active.group, league: active.leagues[0], competitions: list() };
          if (delay) await delay;
        }
        const match = url.pathname.match(/\/contests\/([^/]+)/);
        if (match) {
          const challenge = list().find(item => item.contest.contestId === match[1]);
          if (challenge) {
            const detail = { group: active.group, contest: { id: match[1], status: challenge.contest.contestStatus, maxBracketsPerEntrant: 1, rulesSnapshot: {} }, competition: challenge.competition, games: [], teams: [] };
            if (url.pathname.endsWith("/leaderboard")) body = { detail, rounds: [], participation: [], standings: [], personalSummary: { totalBrackets: 0, completeBrackets: 0 }, poolVisibility: "available" };
            else if (url.pathname.endsWith("/implications")) body = { contestId: match[1], groupId: active.group.id, subjects: [], subject: null, poolState: "pre_lock", readiness: "selection_required", contestLock: { locked: false } };
            else if (url.pathname.endsWith("/master-bracket")) body = { masterBracket: null, entrants: [], subjects: [] };
            else body = detail;
          }
        }
        await route.fulfill({ json: body }).catch(() => {});
      });
    }
    let page = await context.newPage();
    await intercept(page);
    await page.goto(base + "/bracket-challenge");
    const mobile = () => page.locator(".app-mobile-bottom-nav");
    const expected = async (id) => {
      await page.waitForFunction(id => document.querySelector(".app-mobile-bottom-nav a[aria-label='Bracket']")?.getAttribute("href") === "/bracket-challenge/" + id + "/bracket", id);
      assert.equal(await mobile().getByRole("link").count(), 5);
      assert.equal(await mobile().evaluate(n => Math.min(n.getBoundingClientRect().bottom, visualViewport.height) - n.getBoundingClientRect().top), 71);
      assert.equal(await page.locator(".app-desktop-nav a").filter({ hasText: /^Bracket$/ }).getAttribute("href"), "/bracket-challenge/" + id + "/bracket");
    };
    await expected("a-official");
    await page.locator('article').filter({ hasText: "a-alternate" }).getByRole("link", { name: /View Challenge/ }).click();
    await page.waitForURL(/a-alternate$/);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('bracket-contest-history:["a","member-a","a-bracket_challenge"]') || "[]")[0] === "a-alternate");
    await page.close();
    page = await context.newPage();
    await intercept(page);
    await page.goto(base + "/bracket-challenge");
    await expected("a-alternate");
    await page.reload();
    await expected("a-alternate");
    await page.goto(base + "/bracket-challenge/a-historical?entryId=9");
    await page.waitForURL(/a-historical/);
    await page.waitForFunction(() => document.querySelector(".app-mobile-bottom-nav a[aria-label='Insights']")?.getAttribute("href") === "/bracket-challenge/a-historical/insights?entryId=9&view=competition");
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('bracket-contest-history:["a","member-a","a-bracket_challenge"]') || "[]")[0] === "a-historical");
    await page.goto(base + "/bracket-challenge");
    await expected("a-alternate");

    await page.getByRole("button", { name: /Switch sport, currently Bracket Challenge/ }).click();
    await page.getByRole("button", { name: /NBA$/ }).click();
    await page.waitForURL(/\/home\?sport=nba/);
    await page.getByRole("button", { name: /Switch sport, currently NBA/ }).click();
    await page.getByRole("button", { name: /Bracket Challenge/ }).click();
    await page.waitForURL(/\/bracket-challenge$/);
    await expected("a-alternate");

    await page.getByRole("button", { name: "Active Group: Group a" }).click();
    await page.getByRole("menuitem", { name: "Group b" }).click();
    await expected("b-official");
    await page.getByRole("button", { name: "Active Group: Group b" }).click();
    await page.getByRole("menuitem", { name: "Group a" }).click();
    await expected("a-alternate");
    await page.setViewportSize({ width: 1024, height: 844 });
    const desktop = page.locator(".app-desktop-nav");
    await desktop.waitFor();
    const desktopLinks = ["Leaderboard", "Bracket", "Live Scores", "Insights"];
    for (const label of desktopLinks) assert.equal(await desktop.getByRole("link", { name: label, exact: true }).count(), 1);
    assert.equal(await desktop.getByRole("link", { name: "Insights", exact: true }).getAttribute("href"), "/bracket-challenge/a-alternate/insights");
    await page.setViewportSize({ width: 390, height: 844 });

    oldOnly = true;
    await page.reload();
    await expected("a-historical");
    empty = true;
    await page.reload();
    await page.getByText("No competitions available").waitFor();
    await mobile().getByRole("link", { name: "Insights" }).click();
    await page.waitForURL(base + "/bracket-challenge");
    await page.getByText("No competitions available").waitFor();
    assert.ok(!(await page.url()).includes("destination"));
    empty = false;
    oldOnly = false;
    let release;
    delay = new Promise(resolve => { release = resolve; });
    await page.reload();
    await mobile().getByRole("link", { name: "Bracket" }).waitFor();
    assert.equal(await mobile().locator('[aria-disabled="true"]').count(), 0);
    await mobile().getByRole("link", { name: "Bracket" }).click();
    delay = null; release();
    await page.waitForURL(/a-alternate\/bracket$/);
    await context.close();
  } finally {
    await browser.close();
  }
});
