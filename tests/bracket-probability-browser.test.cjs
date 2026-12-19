/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const test = require("node:test");
const modulePath = process.env.FOOTBALL_BROWSER_MODULE;
const base = process.env.BRACKET_DEV_BROWSER_URL;

test("isolated probability simulator updates after official results and protects pre-lock privacy", {
  skip: !(modulePath && base) && "Set Chromium and Dev URL",
  timeout: 120000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    for (const width of [320, 390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: width < 640, hasTouch: width < 640 });
      const external = [];
      await page.route("**/*", async route => {
        if (new URL(route.request().url()).origin !== new URL(base).origin) {
          external.push(route.request().url());
          return route.abort();
        }
        if (new URL(route.request().url()).pathname.startsWith("/api/")) return route.fulfill({ json: {} });
        return route.continue();
      });
      await page.goto(base + "/dev/cfp-simulation");
      await page.getByLabel("Simulation scenario").selectOption("probability-start");
      await page.getByLabel("Simulation experience").selectOption("probability");
      const panel = page.getByRole("region", { name: "Chance to Win simulation" });
      await panel.getByText(/2,048 legal remaining/).waitFor();
      await panel.getByRole("heading", { name: "If either team wins" }).waitFor();
      const first = await panel.innerText();
      await page.getByLabel("Simulation game state").selectOption("live");
      assert.equal(await panel.innerText(), first);
      await page.getByLabel("Simulation game state").selectOption("official_final");
      await panel.getByText(/1,024 legal remaining/).waitFor();
      assert.ok(await panel.getByText(/pp from previous result/).count() > 0);
      await page.getByLabel("Simulation contest lock").selectOption("before");
      await panel.getByText("Group estimates become available after lock.").waitFor();
      assert.equal(await panel.getByText("Alex", { exact: true }).count(), 0);
      await page.getByLabel("Simulation contest lock").selectOption("after");
      await page.getByLabel("Simulation probability ratings").selectOption("stale");
      await panel.getByText("Ratings are stale.").waitFor();
      await page.getByLabel("Simulation probability ratings").selectOption("missing");
      await panel.getByText("Ratings are unavailable.").waitFor();
      await page.getByLabel("Simulation probability ratings").selectOption("available");
      await page.getByLabel("Simulation scenario").selectOption("probability-shared");
      await page.getByLabel("Simulation experience").selectOption("probability");
      await panel.getByText(/2 legal remaining/).waitFor();
      await panel.getByText("Mathematically eliminated").waitFor();
      assert.equal(await panel.getByText("Shared 1st", { exact: false }).count() >= 4, true);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(external.filter(url => /collegefootball|collegebasketball|supabase|espn\.com/.test(url)), []);
      await page.close();
    }
  } finally { await browser.close(); }
});

test("production Chance to Win components work in the eleven-participant simulator", {
  skip: !(modulePath && base) && "Set Chromium and Dev URL",
  timeout: 120000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    for (const width of [320, 390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: width < 640, hasTouch: width < 640 });
      await page.route("**/*", async route => {
        if (new URL(route.request().url()).origin !== new URL(base).origin) return route.abort();
        if (new URL(route.request().url()).pathname.startsWith("/api/")) return route.fulfill({ json: {} });
        return route.continue();
      });
      await page.goto(base + "/dev/cfp-simulation");
      await page.getByLabel("Simulation scenario").selectOption("probability-eleven");
      const section = page.getByRole("region", { name: "Chance to Win", exact: true });
      const list = section.getByRole("list", { name: "Chance to Win participants" });
      const chart = section.locator("[data-chance-chart]");
      await list.waitFor();
      assert.equal(await list.locator("details").count(), 11);
      assert.equal(await list.locator("details[open]").count(), 0);
      assert.match(await chart.locator("[aria-live]").innerText(), /Alex/);
      const row = list.locator("details").filter({ has: page.locator("summary").getByText("Jordan", { exact: true }) });
      await row.locator("summary").click();
      await row.getByText("Chance of 1st", { exact: true }).waitFor();
      assert.match(await chart.locator("[aria-live]").innerText(), /Jordan/);
      const segment = chart.getByRole("button", { name: /Alex · / });
      await segment.focus();
      await segment.press("Enter");
      assert.match(await chart.locator("[aria-live]").innerText(), /Alex/);
      const tapSegment = chart.locator("circle[role=button]");
      const target = await tapSegment.evaluateAll(nodes => {
        const node = nodes.find(n => parseFloat(n.getAttribute("stroke-dasharray")) >= 8);
        if (!node) return null;
        const length = parseFloat(node.getAttribute("stroke-dasharray"));
        const start = -parseFloat(node.getAttribute("stroke-dashoffset"));
        const angle = (start + length / 2) * 2 * Math.PI / 100;
        const point = node.ownerSVGElement.createSVGPoint();
        point.x = 100 + 79 * Math.cos(angle); point.y = 100 + 79 * Math.sin(angle);
        const screen = point.matrixTransform(node.getScreenCTM());
        return { x: screen.x, y: screen.y, label: node.getAttribute("aria-label").split(" · ")[0] };
      });
      assert.ok(target);
      if (width < 640) await page.touchscreen.tap(target.x, target.y);
      else await page.mouse.click(target.x, target.y);
      assert.match(await chart.locator("[aria-live]").innerText(), new RegExp(target.label));
      const chartBefore = await chart.locator("circle[role=button]").evaluateAll(nodes => nodes.map(n => [n.getAttribute("stroke"), n.getAttribute("stroke-dasharray")]));
      await page.getByLabel("Simulation game state").selectOption("live");
      assert.deepEqual(await chart.locator("circle[role=button]").evaluateAll(nodes => nodes.map(n => [n.getAttribute("stroke"), n.getAttribute("stroke-dasharray")])), chartBefore);
      await page.getByLabel("Simulation game state").selectOption("official_final");
      const chartAfter = await chart.locator("circle[role=button]").evaluateAll(nodes => nodes.map(n => [n.getAttribute("stroke"), n.getAttribute("stroke-dasharray")]));
      assert.notDeepEqual(chartAfter, chartBefore);
      assert.ok(chartAfter.every(([color]) => chartBefore.some(([oldColor]) => color === oldColor)));
      assert.equal(await row.locator("summary").count(), 1);
      assert.equal(await row.getAttribute("open"), "");
      await page.getByLabel("Simulation probability ratings").selectOption("stale");
      await section.getByText("Team ratings need an update.").waitFor();
      await page.getByLabel("Simulation probability ratings").selectOption("missing");
      await section.getByText("Winning estimates are temporarily unavailable.").waitFor();
      await page.getByLabel("Simulation probability ratings").selectOption("available");
      await list.waitFor();
      await page.getByLabel("Simulation contest lock").selectOption("before");
      await page.getByText("Group coverage opens at lock").waitFor();
      assert.equal(await section.count(), 0);
      await page.getByLabel("Simulation contest lock").selectOption("after");
      await page.getByRole("button", { name: "By Participant", exact: true }).click();
      await page.getByText("Estimated chance of 1st", { exact: true }).waitFor();
      await page.getByLabel("Viewing bracket").selectOption({ label: "Jordan (fictional) · Bracket 1" });
      await page.getByLabel("Simulation experience").selectOption("game");
      await page.getByLabel("Current chance of 1st").waitFor();
      assert.equal(await page.getByLabel("Conditional chance of 1st").count(), 0);
      await page.getByLabel("Simulation game state").selectOption("pregame");
      await page.getByLabel("Conditional chance of 1st").first().waitFor();
      assert.equal(await page.getByLabel("Conditional chance of 1st").count(), 2);
      await page.getByLabel("Simulation scenario").selectOption("probability-shared");
      await section.getByText("Eliminated", { exact: true }).waitFor();
      const sharedRow = list.locator("details").filter({ has: page.locator("summary").getByText("Alex", { exact: true }) });
      await sharedRow.locator("summary").click();
      await sharedRow.getByText("Shared 1st", { exact: true }).waitFor();
      await sharedRow.getByText("Sole winner", { exact: true }).waitFor();
      await sharedRow.getByText("First place can only be shared after tiebreakers are applied.", { exact: true }).waitFor();
      const soloRow = list.locator("details").filter({ has: page.locator("summary").getByText("Casey", { exact: true }) });
      await soloRow.locator("summary").click();
      await soloRow.getByText("Can win via tiebreaker", { exact: true }).waitFor();
      await soloRow.getByText("Cannot finish alone in 1st on bracket points, but can still win through the championship tiebreaker.", { exact: true }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.close();
    }
  } finally { await browser.close(); }
});

test("history chart shows eleven participants, corrections, stale data and privacy at mobile and desktop widths", {
  skip: !(modulePath && base) && "Set Chromium and Dev URL", timeout: 120000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    for (const width of [320,390,1024]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: width < 640, hasTouch: width < 640 });
      await page.route("**/*", async route => {
        if (new URL(route.request().url()).origin !== new URL(base).origin) return route.abort();
        if (new URL(route.request().url()).pathname.startsWith("/api/")) return route.fulfill({json:{}});
        return route.continue();
      });
      await page.goto(base + "/dev/cfp-simulation");
      await page.getByLabel("Simulation scenario").selectOption("probability-history");
      const chart = page.getByRole("region",{name:"Chance of 1st Over Time"});
      await chart.waitFor();
      assert.equal(await chart.getByLabel("Highlight").locator("option").count(),11);
      await chart.getByLabel("Highlight").selectOption("3");
      assert.match(await chart.innerText(),/Casey/);
      await chart.getByRole("button",{name:"Before the first game"}).focus();
      await chart.getByRole("button",{name:"Before the first game"}).press("Enter");
      assert.match(await chart.innerText(),/Before the first game/);
      await chart.getByText("Show / hide").click();
      await chart.getByRole("checkbox",{name:"Jordan"}).uncheck();
      assert.equal(await chart.getByRole("checkbox",{name:"Jordan"}).isChecked(),false);
      await chart.getByText("Show / hide").click();
      await page.getByLabel("Simulation game", { exact: true }).selectOption("r1-1");
      await page.getByLabel("Simulation winner").selectOption("sim-team-8");
      await chart.getByRole("button",{name:"Result correction"}).waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
      await page.getByLabel("Simulation probability ratings").selectOption("stale");
      await chart.waitFor();
      await page.getByLabel("Simulation contest lock").selectOption("before");
      assert.equal(await chart.count(),0);
      await page.close();
    }
  } finally { await browser.close(); }
});

test("eliminated brackets see cumulative finishing chances, relevant conditional cards and scoring fallback", {
  skip: !(modulePath && base) && "Set Chromium and Dev URL", timeout: 120000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    for(const width of [320,390,1024]){
      const page = await browser.newPage({viewport:{width,height:844},isMobile:width<640,hasTouch:width<640});
      await page.route("**/*", async route=>{
        if(new URL(route.request().url()).origin!==new URL(base).origin)return route.abort();
        if(new URL(route.request().url()).pathname.startsWith("/api/"))return route.fulfill({json:{}});
        return route.continue();
      });
      await page.goto(base+"/dev/cfp-simulation");
      await page.getByLabel("Simulation scenario").selectOption("probability-placement-top3");
      const list=page.getByRole("list",{name:"Chance to Win participants"});
      const row=list.locator("details").filter({has:page.locator("summary").getByText("Jordan",{exact:true})});
      const bars=row.locator('[aria-label="Finishing position probabilities"]');
      await row.locator("summary").waitFor();
      assert.equal(await bars.isVisible(),false);
      await row.locator("summary").click();
      await bars.waitFor();
      assert.match(await bars.innerText(),/1st\s+0%/);
      assert.match(await bars.innerText(),/Top 2\s+0%/);
      assert.match(await bars.innerText(),/Top 3\s+17\.3%/);
      await page.getByRole("button",{name:"By Participant",exact:true}).click();
      await page.getByRole("heading",{name:"Bracket outlook"}).waitFor();
      await page.getByText(/a top-three finish/).first().waitFor();
      assert.match(await page.locator('[aria-label="Finishing position probabilities"]').innerText(),/Top 3\s+17\.3%/);
      await page.getByLabel("Simulation experience").selectOption("game");
      await page.getByLabel("Current chance of Top 3").waitFor();
      assert.equal(await page.getByLabel("Conditional chance of Top 3").count(),2);
      assert.ok(await page.getByText(/estimated .* chance of a top-three finish/).count()>0);
      await page.getByLabel("Simulation scenario").selectOption("probability-placement-top2");
      await page.getByLabel("Simulation experience").selectOption("game");
      await page.getByLabel("Current chance of Top 2").waitFor();
      assert.equal(await page.getByLabel("Conditional chance of Top 2").count(),2);
      await page.getByLabel("Simulation scenario").selectOption("probability-placement-out");
      await page.getByLabel("Simulation experience").selectOption("game");
      await page.getByText(/Best possible finish on points:/).waitFor();
      assert.equal(await page.getByLabel(/Current chance of/).count(),0);
      await page.getByLabel("Simulation experience").selectOption("participant");
      assert.match(await page.locator('[aria-label="Finishing position probabilities"]').innerText(),/Top 3\s+0%/);
      await page.getByLabel("Simulation contest lock").selectOption("before");
      assert.equal(await page.locator('[aria-label="Finishing position probabilities"]').count(),0);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.close();
    }
  }finally{await browser.close();}
});
