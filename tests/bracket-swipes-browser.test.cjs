/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const test = require("node:test");

const modulePath = process.env.FOOTBALL_BROWSER_MODULE;
const base = process.env.BRACKET_DEV_BROWSER_URL;

test("mobile Make Picks swipes navigate rounds without saving picks or hijacking vertical scroll", {
  skip: !(modulePath && base) && "Set Chromium and Dev URL",
  timeout: 60000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(8_000);
    const session = await page.context().newCDPSession(page);
    const saved = [];
    let locked = false;
    const picks = {};
    const entrants = [{ id: "self", kind: "account", displayName: "Alex" }, { id: "managed", kind: "managed", displayName: "Nico" }];
    const teams = ["Tennessee", "Georgia"].map((displayName, index) => ({
      displayName, seed: index + 1, providerTeamId: String(index + 1), logoUrl: null, abbreviation: null,
    }));
    const games = ["first_round", "quarterfinal", "semifinal", "championship"].flatMap((roundKey, i) =>
      Array.from({ length: i === 0 ? 4 : 1 }, (_, j) => ({
        id: i * 10 + j + 1, gameKey: `game-${i + 1}-${j + 1}`, roundKey, roundOrder: i + 1, gameOrder: j + 1,
        sourceATeamId: "1", sourceBTeamId: "2", sourceAGameId: null, sourceBGameId: null,
        sourceASeed: 1, sourceBSeed: 2, status: "scheduled", lockAt: null,
      })),
    );
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      let json = {};
      if (url.pathname.endsWith("/contests/swipe-fixture")) json = {
        competition: { id: 1, name: "CFP swipe fixture", season: 2026, formatKey: "cfp" },
        group: { name: "Test Group" },
        contest: { id: "swipe-fixture", status: locked ? "locked" : "open", maxBracketsPerEntrant: locked ? 1 : 2, managedEntrantsAllowed: true, rulesSnapshot: {} },
        games, teams,
      };
      if (url.pathname.endsWith("/master-bracket")) {
        const entrantId = url.searchParams.get("entrantId") ?? "self";
        if (request.method() === "PATCH") {
          const change = request.postDataJSON();
          saved.push(change);
          picks[change.entrantId] = { ...picks[change.entrantId], [change.gameKey]: change.teamId };
          json = { picks: picks[change.entrantId] };
        } else if (locked) {
          const id = Number(url.searchParams.get("entryId")) || 1;
          const subjects = [{ entryId: 1, label: "Alex" }, { entryId: 2, label: "Nico" }, { entryId: 3, label: "Jordan" }];
          json = { subjects, contestEntry: { id, lockedAt: "2026-12-19" },
            selectedEntrantId: String(id), masterBracket: { id: String(id), entrantName: subjects[id - 1].label,
              picks: { "game-1-1": "2" }, tiebreakerValue: 48 + id, readOnly: id === 3 } };
        } else {
          json = { masterBracket: { id: entrantId, picks: picks[entrantId] ?? {}, entrantName: entrants.find(({ id }) => id === entrantId).displayName },
            entrants, selectedEntrantId: entrantId };
        }
      }
      await route.fulfill({ json }).catch(() => {});
    });

    async function swipe(target, dx, dy) {
      await target.evaluate((node) => node.scrollIntoView({ block: "center", inline: "nearest" }));
      const box = await target.boundingBox();
      const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
      const touch = (type, progress) => session.send("Input.dispatchTouchEvent", {
        type, touchPoints: type === "touchEnd" ? [] : [{ x: x + dx * progress, y: y + dy * progress, id: 0 }],
      });
      const scrollBefore = await page.evaluate(() => scrollY);
      await touch("touchStart", 0);
      for (const step of [0.2, 0.4, 0.6, 0.8, 1]) await touch("touchMove", step);
      await touch("touchEnd", 1);
      return scrollBefore;
    }

    const active = page.locator('button[aria-current="true"]');
    const activeRound = () => active.innerText();
    const waitForRound = (label) => active.filter({ hasText: label }).waitFor();
    const team = () => page.getByRole("button", { name: /1 Tennessee/ }).first();
    await page.goto(`${base}/bracket-challenge/swipe-fixture/bracket`);
    await team().waitFor();
    await swipe(team(), 110, 0);
    assert.match(await activeRound(), /First Round/);
    const scrollBefore = await swipe(team(), -22, -95);
    await page.waitForFunction((before) => scrollY > before, scrollBefore);
    assert.match(await activeRound(), /First Round/);
    await swipe(team(), -120, 5);
    await waitForRound("Quarterfinals");
    assert.match(await activeRound(), /Quarterfinals/);
    assert.equal(saved.length, 0);

    await swipe(team(), 120, -5);
    await waitForRound("First Round");
    assert.match(await activeRound(), /First Round/);
    await team().evaluate((node) => node.scrollIntoView({ block: "center" }));
    await team().click();
    await page.getByText(/Changes saved/).waitFor();
    assert.match(await activeRound(), /1\/4/);
    assert.deepEqual(saved, [{ gameKey: "game-1-1", teamId: "1", entrantId: "self", bracketNumber: 1 }]);

    await page.getByLabel("Entrant", { exact: true }).selectOption("managed");
    await page.waitForURL(/entrantId=managed/);
    await page.getByText("Nico's bracket", { exact: true }).waitFor();
    await team().waitFor();
    await swipe(team(), -120, 0);
    await waitForRound("Quarterfinals");
    assert.match(await activeRound(), /Quarterfinals/);
    await team().evaluate((node) => node.scrollIntoView({ block: "center" }));
    await team().click();
    await page.getByText(/Changes saved/).waitFor();
    assert.deepEqual(saved.at(-1), { gameKey: "game-2-1", teamId: "1", entrantId: "managed", bracketNumber: 1 });

    await page.getByRole("button", { name: /Championship/ }).click();
    await swipe(team(), -120, 0);
    assert.match(await activeRound(), /Championship/);
    await swipe(page.getByRole("spinbutton", { name: "Championship Total Points" }), 75, 0);
    assert.match(await activeRound(), /Championship/);
    assert.equal(saved.length, 2);

    locked = true;
    await page.goto(base + "/bracket-challenge/swipe-fixture/bracket");
    await page.waitForURL(/entryId=1/);
    await page.getByRole("button", { name: "Round View" }).waitFor();
    await page.getByLabel("Viewing bracket").selectOption("3");
    await page.waitForURL(/entryId=3/);
    await page.getByText("Jordan's bracket", { exact: true }).waitFor();
    await page.getByRole("button", { name: /Championship/ }).click();
    await page.getByText("51 points", { exact: true }).waitFor();
    assert.equal(await page.getByRole("spinbutton", { name: "Championship Total Points" }).count(), 0);
    assert.match(await page.getByRole("link", { name: /implications for this bracket/ }).getAttribute("href"), /entryId=3/);
    assert.equal(saved.length, 2);
  } finally {
    await browser.close();
  }
});
