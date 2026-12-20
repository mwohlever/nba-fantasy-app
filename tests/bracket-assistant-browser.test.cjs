/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const test = require("node:test");
const base = process.env.BRACKET_DEV_BROWSER_URL;
const browserModule = process.env.FOOTBALL_BROWSER_MODULE;
const options = { skip: !(base && browserModule) && "Set isolated Dev URL and browser", timeout: 120000 };
const launch = () => require(browserModule).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });

test("isolated assistant sheet keeps context across destinations, supports links, privacy, errors and mobile geometry", options, async () => {
  const browser = await launch();
  try {
    for (const width of [320, 390, 1100]) {
      const page = await browser.newPage({ viewport: { width, height: 850 }, isMobile: width < 600, hasTouch: width < 600 });
      const api = [], errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.route("**/api/**", route => { api.push(route.request().url()); return route.fulfill({ status: 403, body: "{}" }); });
      await page.goto(`${base}/dev/cfp-simulation`);
      const destinations = page.getByRole("navigation", { name: "Simulation Bracket destinations" });
      const header = page.getByRole("button", { name: "Ask the Bracket", exact: true });
      const modal = page.getByRole("dialog", { name: "Ask the Bracket" });
      const close = () => modal.getByRole("button", { name: "Close Ask the Bracket" }).click();
      async function ask(text) {
        await modal.getByRole("textbox", { name: "Ask a question" }).fill(text);
        await modal.getByRole("button", { name: "Send question" }).click();
      }
      await page.getByRole("combobox", { name: "Simulation scenario" }).selectOption("probability-eleven");
      await destinations.getByRole("button", { name: "Live", exact: true }).click();
      await page.getByRole("button", { name: "first round · Game 1", exact: true }).click();
      const gameTrigger = page.getByRole("button", { name: "Ask the Bracket", exact: true });
      await gameTrigger.scrollIntoViewIfNeeded();
      const originalScroll = await page.evaluate(() => window.scrollY);
      await gameTrigger.click();
      await modal.getByRole("button", { name: "Who picked each team?" }).waitFor();
      const box = await modal.boundingBox();
      assert.ok(box.width <= width && box.x >= 0 && box.x + box.width <= width + 1);
      if (width < 600) assert.equal(box.width, width);
      else assert.ok(box.width <= 440 && box.x > 600);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth));
      await modal.getByRole("button", { name: "Who picked each team?" }).click();
      await modal.getByText(/8 brackets picked River Rebels/).waitFor();
      await ask("Which of them benefits most if they win?");
      await modal.getByText(/biggest gain/).first().waitFor();
      await ask("And what about me?");
      await modal.getByText(/Your.*estimated chance of 1st/).first().waitFor();
      await close();
      assert.ok(Math.abs(await page.evaluate(() => window.scrollY) - originalScroll) <= 1);
      for (const destination of ["Home", "Standings", "Bracket", "Live", "Insights"]) {
        await destinations.getByRole("button", { name: destination, exact: true }).click();
        await header.click();
        await modal.getByText(/8 brackets picked River Rebels/).waitFor();
        await close();
      }
      await header.click();
      await modal.getByText(/8 brackets picked River Rebels/).waitFor();
      const relevantLink = modal.getByRole("link", { name: "Game Implications ↗" }).last();
      await relevantLink.click();
      await page.getByRole("button", { name: "Ask the Bracket", exact: true }).waitFor();
      await header.click();
      await modal.getByText(/8 brackets picked River Rebels/).waitFor();
      await modal.getByRole("button", { name: "Start new conversation" }).click();
      await modal.getByRole("button", { name: "Who picked each team?" }).waitFor();
      assert.equal(await modal.getByText(/8 brackets picked River Rebels/).count(), 0);
      if (width < 600) {
        // A smaller visible viewport approximates the keyboard reducing the available space.
        await page.setViewportSize({ width, height: 420 });
        const input = modal.getByRole("textbox", { name: "Ask a question" });
        await input.focus();
        const composer = await modal.getByRole("button", { name: "Send question" }).boundingBox();
        assert.ok(composer.y + composer.height <= 420 + 1);
        assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".ask-bracket-input textarea")).fontSize), "16px");
        await page.setViewportSize({ width, height: 850 });
      }
      await close();
      await page.getByText("Ask the Bracket preview controls", { exact: true }).click();
      if (width === 390) {
        // Switch active participant, then distinguish "this" and "me".
        await destinations.getByRole("button", { name: "Bracket", exact: true }).click();
        await page.getByLabel("Simulation bracket perspective").selectOption("2");
        await header.click();
        await modal.getByText("Viewing Jordan", { exact: true }).waitFor();
        await ask("Can this bracket still win?");
        await modal.getByText(/Jordan.*mathematically|Jordan.*can still finish|Jordan has.*points|Jordan.*estimated chance of 1st/).first().waitFor();
        await ask("Can I still win?");
        await modal.getByText(/Your estimated chance of 1st|You're still in contention|You have.*points/).first().waitFor();
        await ask("Can I still finish third?");
        await modal.getByText(/Your estimated chance of Top 3/).first().waitFor();
        await ask("What about Jordan?");
        await modal.getByText(/Jordan's estimated chance of Top 3/).first().waitFor();
        await close();
        await page.getByLabel("Simulation assistant group").selectOption("another-group");
        await header.click();
        await modal.getByText("What’s on your mind?").waitFor();
        assert.equal(await modal.locator(".ask-bracket-user").filter({ hasText: "Can I still win?" }).count(), 0);
        await close();
        await page.getByLabel("Simulation assistant contest").selectOption("cfp-test-simulation");
        await header.click();
        await modal.getByText("What’s on your mind?").waitFor();
        await close();
        for (const [mode, text] of [["error", /temporarily unavailable/], ["timeout", /longer than expected/], ["budget", /spending limit/]]) {
          await page.getByLabel("Simulation assistant response").selectOption(mode);
          await header.click();
          await modal.getByRole("textbox", { name: "Ask a question" }).waitFor();
          await ask("Can I still win?");
          await modal.getByText(text).first().waitFor();
          await close();
        }
        await page.getByLabel("Simulation assistant response").selectOption("slow");
        await header.click();
        await modal.getByRole("textbox", { name: "Ask a question" }).waitFor();
        await ask("Can I still win?");
        await modal.getByText("Checking the brackets…").waitFor();
        await close();
        await header.click();
        await modal.getByText(/Your estimated chance of 1st|You have.*points/).first().waitFor();
        await close();
      }
      await page.getByLabel("Simulation contest lock").selectOption("before");
      await header.click();
      await modal.getByText("Your authorized brackets only").waitFor();
      assert.equal(await modal.getByRole("button", { name: "Who picked each team?" }).count(), 0);
      await close();
      const launcherBox = await header.boundingBox();
      assert.ok(launcherBox.width >= 44 && launcherBox.x + launcherBox.width <= width);
      if (width < 600) assert.ok(launcherBox.y + launcherBox.height <= 850 - 71);
      await page.getByRole("button", { name: "Dismiss Ask the Bracket for this session" }).click();
      await destinations.getByRole("button", { name: "Home", exact: true }).click();
      assert.equal(await header.count(), 0);
      await page.reload();
      assert.equal(await header.count(), 0);
      // Clearing session storage simulates a new app session.
      await page.evaluate(() => sessionStorage.clear());
      await page.reload();
      await header.waitFor();
      await page.getByText("Ask the Bracket preview controls", { exact: true }).click();
      await page.getByLabel("Simulation assistant availability").selectOption("off");
      assert.equal(await header.count(), 0);
      assert.equal(await page.getByRole("button", { name: "Ask the Bracket", exact: true }).count(), 0);
      assert.deepEqual(api, []);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
});

test("actual Bracket Challenge header keeps one conversation through all five destinations and opens the game context", {
  ...options, skip: !(base && browserModule && ["true", "false"].includes(process.env.ASK_BRACKET_TEST_ENABLED)) && "Run against the isolated Dev server with explicit feature flag",
}, async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 780 }, isMobile: true, hasTouch: true });
    const contestId = "fixture-cfp", groupId = "fixture-group";
    const group = { group: { id: groupId, name: "Test Group", slug: "fixture", isActive: true }, membership: { id: "fixture-member", role: "member", isActive: true },
      leagues: [{ id: "league", sportKey: "bracket_challenge", isEnabled: true, settings: {} }], canAdministerGroup: false, isSuperAdmin: false };
    const competition = { id: 1, name: "Fixture CFP", year: 2026, season: 2026, sportKey: "college_football", formatKey: "cfp", status: "open", startsAt: "2026-12-19T00:00:00Z", gameCount: 1 };
    const contest = { id: contestId, status: "locked", lockAt: null, maxBracketsPerEntrant: 1, rulesSnapshot: {} };
    const detail = { group: group.group, competition, contest, games: [], teams: [] };
    const subject = { contestId, competitionId: 1, entryId: 1, entrantId: "fixture-entrant", masterBracketId: "m1", entrantName: "Alex", label: "Alex", bracketNumber: 1, isAccountOwner: true, snapshotStatus: "frozen" };
    const game = { gameKey: "r1-1", bracketGameId: 1, roundKey: "first_round", roundOrder: 1, gameOrder: 1, scheduledAt: null, officialStatus: "scheduled",
      participants: { a: { status: "unresolved", sourceLabel: "First team" }, b: { status: "unresolved", sourceLabel: "Second team" } }, provider: { mappingState: "unmapped" } };
    const requests = [], errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/**", async route => {
      const url = new URL(route.request().url());
      let json = {};
      if (url.pathname === "/api/groups/context") json = { context: group, groups: [] };
      else if (url.pathname === "/api/me") json = { success: true, user: { id: "fixture-user", displayName: "Alex", role: "player", teamId: 1 }, groupContext: group };
      else if (url.pathname === "/api/bracket-challenge/competitions") json = { group: group.group, league: group.leagues[0],
        competitions: [{ competition, contest: { contestId, contestStatus: "locked", contestLockAt: null, maxBracketsPerEntrant: 1 }, personalSummary: { totalBrackets: 0, completeBrackets: 0 } }] };
      else if (url.pathname.endsWith("/ask")) {
        if (route.request().method() === "POST") {
          const body = route.request().postDataJSON();
          requests.push(body);
          json = { status: "answer", answer: "You have an 8.2% estimated chance of 1st.", links: [], continuation: "fixture-continuation", privacyKey: "fixture-key" };
        } else json = { groupId, contestId, privacyKey: "fixture-key", groupName: group.group.name, competitionName: competition.name, viewedName: "Alex", viewedIsOwner: true,
          ownCount: 1, hasOthers: true, scope: "frozen_group", exact: true, probabilities: true, history: true, hasOfficialResults: true, hasUpcoming: true,
          gameLabel: url.searchParams.has("game") ? "River Rebels vs. Lake Lions" : null, gameFinal: false };
      }
      else if (url.pathname.endsWith("/leaderboard")) json = { detail, rounds: [], participation: [], standings: [], personalSummary: { totalBrackets: 0, completeBrackets: 0 }, poolVisibility: "available" };
      else if (url.pathname.endsWith("/master-bracket")) json = { masterBracket: null, entrants: [], subjects: [] };
      else if (url.pathname.endsWith("/live")) json = { contest, competition, group: group.group, rounds: [{key:"first_round",label:"First round",order:1}], games: [game], provider: {availability:"unavailable"} };
      else if (url.pathname.endsWith("/implications")) json = { contestId, groupId, subjects: [subject], subject, poolState:"available", readiness:"available", contestLock:{locked:true}, competition:{ total:1, hasResults:false, eliminated:0, contenders:1, race:[], stories:[], champions:[], paths:[], clinched:[] } };
      else if (url.pathname.includes("/contests/")) json = detail;
      return route.fulfill({ json }).catch(() => {});
    });
    await page.goto(`${base}/bracket-challenge/${contestId}`);
    // The Next development indicator overlaps Home at narrow widths. Hide only the fixture overlay.
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    const nav = page.locator(".app-mobile-bottom-nav");
    const header = page.locator(".app-mobile-header");
    const trigger = page.getByRole("button", {name:"Ask the Bracket",exact:true});
    const modal = page.getByRole("dialog",{name:"Ask the Bracket"});
    if (process.env.ASK_BRACKET_TEST_ENABLED === "false") {
      await nav.getByRole("link", { name: "Standings", exact: true }).waitFor();
      assert.equal(await trigger.count(), 0);
      assert.equal(await nav.getByRole("link").count(), 5);
      return;
    }
    await trigger.waitFor();
    const dimensions = await nav.evaluate(el => ({ visible: Math.min(el.getBoundingClientRect().bottom, visualViewport.height) - el.getBoundingClientRect().top, count: el.querySelectorAll("a").length }));
    assert.deepEqual(dimensions,{visible:71,count:5});
    for (const width of [320,390]) {
      await page.setViewportSize({width,height:780});
      assert.ok(await header.evaluate(el => el.scrollWidth <= el.clientWidth));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth));
      assert.ok((await trigger.boundingBox()).width>=44);
      if (process.env.ASK_BRACKET_SCREENSHOT_DIR) await page.screenshot({ path: process.env.ASK_BRACKET_SCREENSHOT_DIR + "/header-" + width + ".png" });
    }
    await trigger.click();
    await modal.getByRole("button",{name:"Can I still win?"}).click();
    await modal.getByText("You have an 8.2% estimated chance of 1st.").waitFor();
    await modal.getByRole("button",{name:"Close Ask the Bracket"}).click();
    for (const name of ["Home","Bracket","Live Scores","Insights","Standings"]) {
      await nav.getByRole("link",{name,exact:true}).click();
      await trigger.waitFor();
      await trigger.click();
      await modal.getByText("You have an 8.2% estimated chance of 1st.").waitFor();
      await modal.getByRole("button",{name:"Close Ask the Bracket"}).click();
    }
    await nav.getByRole("link",{name:"Live Scores",exact:true}).click();
    // Open a game using the application's live list without a full page reload.
    await page.waitForURL(/\/live/);
    const liveHref = await nav.getByRole("link",{name:"Live Scores",exact:true}).getAttribute("href");
    await page.evaluate(href => window.history.pushState(null,"",href+"?gameId=r1-1&tab=implications&entryId=1"), liveHref);
    await page.getByRole("button",{name:"Ask the Bracket",exact:true}).click();
    await modal.getByText("River Rebels vs. Lake Lions",{exact:true}).waitFor();
    await modal.getByRole("textbox",{name:"Ask a question"}).fill("And what about me?");
    await modal.getByRole("button",{name:"Send question"}).click();
    await page.waitForFunction(() => document.querySelectorAll(".ask-bracket-answer").length === 2);
    assert.equal(requests[1].continuation,"fixture-continuation");
    assert.equal(requests[1].context.game,"r1-1");
    assert.equal(requests[1].page,"game");
    assert.equal(requests[1].context.entryId,1);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

test("local-only assistant source switch labels paid mode and submits only fictional context", options, async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 850 }, isMobile: true, hasTouch: true });
    let received;
    await page.route("**/api/dev/cfp-assistant", async route => {
      received = route.request().postDataJSON();
      await route.fulfill({ json: { status: "answer", answer: "Haha, love the optimism!", links: [],
        privacyKey: JSON.stringify([true, "default", ["entry:1","entry:2","entry:3","entry:4"]]), continuation: "fixture" } });
    });
    await page.goto(`${base}/dev/cfp-simulation`);
    await page.getByText("Ask the Bracket preview controls", { exact: true }).click();
    const selector = page.getByLabel("Simulation assistant source");
    if (!await selector.count()) return; // Preview requires explicit local enablement.
    await selector.selectOption("genuine");
    await page.getByLabel("Simulation assistant model").selectOption("gpt-6.1-terra");
    await page.getByLabel("Simulation assistant reasoning").selectOption("low");
    await page.getByRole("button", { name: "Ask the Bracket", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "Ask the Bracket" });
    await modal.getByText("Fictional simulator · real AI usage").waitFor();
    await modal.getByRole("textbox", { name: "Ask a question" }).fill("So you're saying there's a chance?!");
    await modal.getByRole("button", { name: "Send question" }).click();
    await modal.getByText("Haha, love the optimism!").waitFor();
    assert.equal(received.page.groupId,"simulation-group");
    assert.equal(received.page.contestId,"cfp-simulation");
    assert.equal(received.locked,true);
    assert.equal(received.model,"gpt-6.1-terra");
    assert.equal(received.effort,"low");
    assert.deepEqual(Object.keys(received).sort(),["effort","locked","model","page","question","ratings","state"]);
    await modal.getByRole("button", { name: "Close Ask the Bracket" }).click();
    await selector.selectOption("free");
    await page.getByRole("button", { name: "Ask the Bracket", exact: true }).click();
    await modal.getByText("Fictional simulator · no AI charges").waitFor();
    assert.equal(await modal.getByText("Haha, love the optimism!").count(),0);
  } finally { await browser.close(); }
});
