/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const test = require("node:test");
const modulePath = process.env.FOOTBALL_BROWSER_MODULE;
const base = process.env.BRACKET_DEV_BROWSER_URL;

test("compact leaderboard rows expand independently and preserve selection through refreshed rankings", {
  skip: !(modulePath && base) && "Set Chromium and Dev URL",
  timeout: 120000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    const contestId = "leaderboard-fixture";
    const group = { id: "fixture-group", name: "Fixture Group", slug: "fixture", isActive: true };
    const league = { id: "fixture-league", sportKey: "bracket_challenge", isEnabled: true, settings: {} };
    const context = { group, membership: { id: "member", role: "member", isActive: true }, leagues: [league] };
    const entries = [
      { entryId: 1, entrantId: "alex", entrantName: "Alex", entrantKind: "account", avatarUrl: null, bracketNumber: 1, bracketName: null, completionState: "locked", isMine: true,
        rank: 1, pointsEarned: 90, maxPossibleScore: 250, correctPicks: 4, pendingPicks: 5, eliminatedPicks: 2, championPick: "Georgia", tiebreakerPrediction: 55, tiebreakerDistance: 3, canViewBracket: true },
      { entryId: 2, entrantId: "nico", entrantName: "Nico", entrantKind: "managed", avatarUrl: null, bracketNumber: 1, bracketName: null, completionState: "locked", isMine: true,
        rank: 2, pointsEarned: 80, maxPossibleScore: 230, correctPicks: 3, pendingPicks: 6, eliminatedPicks: 2, championPick: "Tennessee", tiebreakerPrediction: 50, tiebreakerDistance: 2, canViewBracket: true },
      { entryId: 3, entrantId: "other", entrantName: "Jordan", entrantKind: "account", avatarUrl: null, bracketNumber: 1, bracketName: null, completionState: "locked", isMine: false,
        rank: 3, pointsEarned: 70, maxPossibleScore: 200, correctPicks: 3, pendingPicks: 5, eliminatedPicks: 3, championPick: "Miami", tiebreakerPrediction: null, tiebreakerDistance: null, canViewBracket: true },
    ];
    for (const width of [320, 390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: width < 640, hasTouch: width < 640 });
      await page.clock.install();
      let refreshed = false, locked = true, reads = 0;
      await page.route("**/api/**", async route => {
        const path = new URL(route.request().url()).pathname;
        let data = {};
        if (path === "/api/groups/context") data = { context, groups: [] };
        if (path.endsWith("/competitions")) data = { group, league, competitions: [{ competition: { id: 1, season: 2026, status: "open", startsAt: null }, contest: { contestId, contestStatus: "locked" } }] };
        if (path.endsWith("/leaderboard")) {
          reads++;
          data = {
            detail: { group, contest: { status: locked ? "locked" : "open", maxBracketsPerEntrant: 1, rulesSnapshot: {} }, competition: { id: 1, name: "CFP Fixture", season: 2026, formatKey: "cfp" } },
            picksVisible: locked, poolVisibility: locked ? "available" : "pre_lock", rounds: [],
            championshipTotal: locked ? 52 : null,
            participation: locked ? [] : entries.map(({ entryId, entrantId, entrantName, entrantKind, avatarUrl, bracketNumber, bracketName, isMine }) => ({ entryId, entrantId, entrantName, entrantKind, avatarUrl, bracketNumber, bracketName, isMine, completionState: "complete" })),
            personalSummary: { totalBrackets: 2, completeBrackets: 2 },
            standings: !locked ? [] : refreshed ? [{ ...entries[1], rank: 1, pointsEarned: 100 }, { ...entries[0], rank: 2 }, entries[2]] : entries,
          };
        }
        await route.fulfill({ json: data }).catch(() => {});
      });
      await page.goto(base + "/bracket-challenge/" + contestId);
      const standings = page.getByRole("group", { name: "Bracket standings" });
      await standings.waitFor();
      await page.getByRole("heading", { name: "Standings", exact: true }).waitFor();
      const row = name => standings.locator("details").filter({ has: page.locator("summary").getByText(name, { exact: true }) });
      assert.equal(await standings.locator("details").count(), 3);
      assert.equal(await standings.locator("details[open]").count(), 0);
      assert.equal(await standings.getByText("Maximum possible", { exact: true }).first().isVisible(), false);
      const heights = await standings.locator("summary").evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().height));
      assert.ok(heights.every(height => height >= 44 && height <= 56), JSON.stringify(heights));
      await row("Alex").locator("summary").getByText("Alex", { exact: true }).click();
      await row("Nico").locator("summary").getByText("Nico", { exact: true }).click();
      assert.equal(await standings.locator("details[open]").count(), 2);
      await row("Nico").getByText(/Managed entrant/).waitFor();
      assert.equal(await row("Nico").getByRole("link", { name: "View bracket" }).getAttribute("href"), "/bracket-challenge/" + contestId + "/bracket?entryId=2");
      assert.equal(await row("Nico").getByRole("link", { name: "View insights" }).getAttribute("href"), "/bracket-challenge/" + contestId + "/insights?entryId=2");
      await row("Alex").getByText("Prediction 55 · 3 away", { exact: true }).waitFor();
      const previous = reads;
      refreshed = true;
      await page.clock.fastForward(61_000);
      await standings.locator("summary").first().getByText("Nico", { exact: true }).waitFor();
      assert.ok(reads > previous);
      assert.equal(await standings.locator("details[open]").count(), 2);
      assert.equal(await row("Nico").locator("summary").getByText("100", { exact: true }).count(), 1);
      await row("Alex").locator("summary").click();
      assert.equal(await standings.locator("details[open]").count(), 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

      // Before lock, participation stays available but another participant's picks remain private.
      locked = false;
      await page.reload();
      await page.getByText("Bracket participation is visible; picks remain private until lock.", { exact: true }).waitFor();
      await page.getByRole("heading", { name: "Standings", exact: true }).waitFor();
      assert.equal(await page.getByRole("group", { name: "Bracket standings" }).count(), 0);
      const other = page.locator("details").filter({ has: page.locator("summary").getByText("Jordan", { exact: true }) });
      await other.locator("summary").click();
      assert.equal(await other.getByRole("link", { name: "View bracket" }).count(), 0);
      assert.equal(await other.getByRole("link", { name: "View insights" }).count(), 0);
      const own = page.locator("details").filter({ has: page.locator("summary").getByText("Nico", { exact: true }) });
      await own.locator("summary").click();
      assert.match(await own.getByRole("link", { name: "View bracket" }).getAttribute("href"), /entrantId=nico&bracket=1/);
      assert.match(await own.getByRole("link", { name: "View insights" }).getAttribute("href"), /entrantId=nico&bracket=1/);
      await page.close();
    }
  } finally { await browser.close(); }
});

test("March Madness uses the shared Standings label at both mobile widths", {
  skip: !(modulePath && base) && "Set Chromium and Dev URL", timeout: 120000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    const contestId = "march-madness-fixture";
    const group = { id: "fixture-group", name: "Fixture Group", slug: "fixture", isActive: true };
    const league = { id: "fixture-league", sportKey: "bracket_challenge", isEnabled: true, settings: {} };
    const context = { group, membership: { id: "member", role: "member", isActive: true }, leagues: [league] };
    for (const width of [320,390]) {
      const page = await browser.newPage({ viewport:{width,height:844},isMobile:true,hasTouch:true });
      await page.route("**/api/**",async route=>{
        const path=new URL(route.request().url()).pathname;
        let data={};
        if(path==="/api/groups/context")data={context,groups:[]};
        if(path.endsWith("/competitions"))data={group,league,competitions:[{competition:{id:1,season:2027,sportKey:"mens_college_basketball",formatKey:"ncaa_mens",status:"open",startsAt:null},contest:{contestId,contestStatus:"locked"}}]};
        if(path.endsWith("/leaderboard"))data={detail:{group,contest:{status:"locked",maxBracketsPerEntrant:1,rulesSnapshot:{}},competition:{id:1,season:2027,name:"March Madness fixture",formatKey:"ncaa_mens"}},picksVisible:true,poolVisibility:"available",rounds:[],participation:[],standings:[],personalSummary:{totalBrackets:0,completeBrackets:0}};
        await route.fulfill({json:data}).catch(()=>{});
      });
      await page.goto(base+"/bracket-challenge/"+contestId);
      await page.getByRole("heading",{name:"Standings",exact:true}).waitFor();
      const nav=page.locator(".app-mobile-bottom-nav");
      const standings=nav.getByRole("link",{name:"Standings",exact:true});
      assert.equal(await standings.getAttribute("href"),"/bracket-challenge/"+contestId);
      assert.equal(await standings.locator(".app-mobile-nav-label").evaluate(el=>el.scrollWidth<=el.clientWidth&&getComputedStyle(el).fontSize==="12px"),true);
      assert.equal(await nav.evaluate(n=>Math.min(n.getBoundingClientRect().bottom,visualViewport.height)-n.getBoundingClientRect().top),71);
      assert.deepEqual(await nav.locator(".app-mobile-nav-label").evaluateAll(labels=>labels.filter(el=>el.scrollWidth>el.clientWidth).map(el=>el.textContent)),[]);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.close();
    }
  }finally{await browser.close();}
});
