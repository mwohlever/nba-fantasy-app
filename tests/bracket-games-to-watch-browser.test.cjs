/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const test = require('node:test');
const modulePath = process.env.FOOTBALL_BROWSER_MODULE;
const base = process.env.BRACKET_DEV_BROWSER_URL;
const enabled = Boolean(modulePath && base);
const context = {
  canAdministerGroup: false, isSuperAdmin: false,
  group: { id: 'fixture-group', name: 'Fixture Group', slug: 'fixture', isActive: true },
  membership: { id: 'fixture-membership', role: 'member', isActive: true },
  leagues: [{ id: 'cfp-league', sportKey: 'bracket_challenge', isEnabled: true, settings: {} }],
};
const subjects = [
  { entrantId: 'self', bracketNumber: 1, entryId: 1, label: 'My bracket', snapshotStatus: 'frozen' },
  { entrantId: 'managed', bracketNumber: 1, entryId: 2, label: 'Nico · Bracket 1', snapshotStatus: 'frozen' },
  { entrantId: 'self', bracketNumber: 2, entryId: null, label: 'My second bracket', snapshotStatus: 'draft' },
];
const schedule = (selected) => [1, 2, 3, 4].map(id => ({
  gameId: `r1-${id}`, scheduledAt: '2026-12-19T01:00:00Z', status: id === 2 ? 'live' : 'scheduled',
  participants: [{ name: 'River Rebels', seed: 8 }, { name: 'Lake Lions', seed: 9 }],
  headline: `${selected.label} Game ${id}`, explanation: 'A win keeps the bracket in contention.',
}));

test('Home and Live Scores share the watch selection, hide empty lists, and discard stale responses', {
  skip: !enabled && 'Set Playwright module and Dev URL', timeout: 120000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    for (const width of [320, 390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width < 768 });
      page.setDefaultTimeout(15000);
      let empty = false;
      let single = false;
      let releaseManaged;
      const managed = new Promise((resolve) => { releaseManaged = resolve; });
      let recordManaged;
      const started = new Promise((resolve) => { recordManaged = resolve; });
      await page.route('**/api/**', async route => {
        const url = new URL(route.request().url());
        let body = { success: true };
        if (url.pathname === '/api/groups/context') body = { context, groups: [] };
        if (url.pathname.endsWith('/leaderboard')) body = {
          detail: { group: context.group, contest: { status: 'open', maxBracketsPerEntrant: 2 }, competition: { id: 1, name: 'CFP Fixture', season: 2026, formatKey: 'cfp' } },
          rounds: [], participation: [], standings: [], personalSummary: { totalBrackets: 0, completeBrackets: 0 }, picksVisible: false, poolVisibility: 'pre_lock',
        };
        if (url.pathname.endsWith('/live')) body = {
          group: context.group, contest: { id: 'fixture-watch', status: 'open' },
          competition: { id: 1, name: 'CFP Fixture', season: 2026, formatKey: 'cfp' },
          provider: { availability: 'available' },
          rounds: [{ key: 'first_round', label: 'First Round', order: 1 }],
          games: [{
            bracketGameId: 1, gameKey: 'r1-1', gameOrder: 1, roundKey: 'first_round', officialStatus: 'scheduled',
            participants: { a: { status: 'unresolved' }, b: { status: 'unresolved' } },
            provider: { mappingState: 'unmapped' },
          }],
        };
        if (url.searchParams.get('watch') === '1') {
          const entrantId = url.searchParams.get('entrantId');
          const number = Number(url.searchParams.get('bracketNumber'));
          const entryId = Number(url.searchParams.get('entryId'));
          const selected = subjects.find(row => entryId > 0 ? row.entryId === entryId : row.entrantId === entrantId && row.bracketNumber === number) ?? subjects[0];
          if (selected.entrantId === 'managed') { recordManaged(); await managed; }
          body = { contestId: 'fixture-watch', groupId: context.group.id, subject: selected, subjects, readiness: 'available', poolState: 'available', games: empty ? [] : single ? schedule(selected).slice(0, 1) : schedule(selected) };
        }
        await route.fulfill({ json: body }).catch(() => {});
      });
      await page.goto(`${base}/bracket-challenge/fixture-watch`);
      const watch = page.getByRole('region', { name: 'Games to Watch' });
      await watch.getByText('My bracket Game 1').waitFor();
      assert.equal(await watch.getByRole('link').count(), 3);
      assert.match(await watch.getByRole('link').first().getAttribute('href'), /gameId=r1-1&tab=implications&entryId=1/);
      assert.equal(await watch.getByRole('button', { name: /Show .*more/ }).count(), 0);
      const track = watch.getByRole("list");
      const pagination = watch.getByRole("group", { name: "Games to Watch pagination" });
      if (width < 768) {
        const geometry = await track.evaluate(list => {
          const viewport = list.getBoundingClientRect();
          const cards = [...list.children].map(card => card.getBoundingClientRect());
          return { primary: cards[0].width, viewport: viewport.width, peek: viewport.right - cards[1].left,
            overflow: list.scrollWidth > list.clientWidth, heights: cards.map(card => card.height), snap: getComputedStyle(list).scrollSnapType };
        });
        assert.ok(geometry.primary < geometry.viewport && geometry.primary > geometry.viewport * 0.8);
        assert.ok(geometry.peek > 0 && geometry.peek < 40);
        assert.ok(geometry.overflow);
        assert.equal(new Set(geometry.heights).size, 1);
        assert.match(geometry.snap, /x mandatory/);
        assert.equal(await pagination.getByRole("button").count(), 3);
        await track.scrollIntoViewIfNeeded();
        const box = await watch.getByRole("link").first().boundingBox();
        const cdp = await page.context().newCDPSession(page);
        const x = Math.round(box.x + box.width * 0.8), y = Math.round(box.y + box.height * 0.5);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (const fraction of [0.2, 0.4, 0.6, 0.8, 1]) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: Math.round(x - box.width * 0.7 * fraction), y }] });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await pagination.getByRole("button", { name: "Show game 2 of 3" }).waitFor();
        await page.waitForFunction(() => document.querySelector('[aria-label="Show game 2 of 3"]')?.getAttribute("aria-current") === "true");
        await pagination.getByRole("button", { name: "Show game 1 of 3" }).click();
        await page.waitForFunction(() => document.querySelector('[aria-label="Show game 1 of 3"]')?.getAttribute("aria-current") === "true");
        await cdp.detach();
      } else {
        assert.equal(await pagination.isVisible(), false);
        assert.equal(await track.evaluate(list => getComputedStyle(list).display), "grid");
        assert.equal(await track.evaluate(list => list.scrollWidth > list.clientWidth), false);
      }
      const picker = watch.getByRole('combobox', { name: 'Recommendations for' });
      await picker.selectOption('managed:1');
      await started;
      assert.equal(await watch.getByRole('link').count(), 0);
      await picker.selectOption('self:2');
      await watch.getByText('My second bracket Game 1').waitFor();
      releaseManaged();
      assert.equal(await watch.getByRole('link').count(), 3);
      assert.match(await watch.getByRole('link').first().getAttribute('href'), /tab=implications&entrantId=self&bracket=2/);
      assert.equal(await watch.getByText('Nico · Bracket 1 Game 1').count(), 0);
      assert.ok(await page.locator('body').evaluate(element => element.scrollWidth <= innerWidth));
      await page.goto(`${base}/bracket-challenge/fixture-watch/live`);
      await watch.getByText('My second bracket Game 1').waitFor();
      if (width < 768) {
        assert.equal(await watch.getByRole("list").evaluate(list => getComputedStyle(list).scrollSnapType), "x mandatory");
        assert.equal(await watch.getByRole("group", { name: "Games to Watch pagination" }).getByRole("button").count(), 3);
        assert.ok(await page.locator("body").evaluate(element => element.scrollWidth <= innerWidth));
      }
      assert.ok((await watch.boundingBox()).y < (await page.getByRole('heading', { name: 'First Round', exact: true }).boundingBox()).y);
      await watch.getByRole('link').first().click();
      await page.getByRole('button', { name: 'Back to games' }).waitFor();
      assert.equal(await watch.count(), 0);
      await page.getByRole('button', { name: 'Back to games' }).click();
      await watch.getByText('My second bracket Game 1').waitFor();
      await watch.getByRole('combobox', { name: 'Recommendations for' }).selectOption('self:1');
      await watch.getByText('My bracket Game 1').waitFor();
      await page.goto(`${base}/bracket-challenge/fixture-watch`);
      await watch.getByText('My bracket Game 1').waitFor();
      single = true;
      for (const path of ['', '/live']) {
        await page.goto(`${base}/bracket-challenge/fixture-watch${path}`);
        await watch.getByText('My bracket Game 1').waitFor();
        assert.equal(await watch.getByRole('link').count(), 1);
        assert.equal(await watch.getByRole('group', { name: 'Games to Watch pagination' }).count(), 0);
        assert.equal(await watch.getByRole('list').evaluate(list => list.scrollWidth > list.clientWidth), false);
        if (width < 768) assert.ok(await watch.getByRole('list').evaluate(list => Math.abs(list.firstElementChild.getBoundingClientRect().width - list.clientWidth) < 1));
      }
      empty = true;
      for (const path of ['', '/live']) {
        const response = page.waitForResponse((res) => res.url().includes('watch=1') && res.ok());
        await page.goto(`${base}/bracket-challenge/fixture-watch${path}`);
        await response;
        assert.equal(await watch.count(), 0);
      }
      await page.close();
    }
  } finally { await browser.close(); }
});

test('simulator Watch evolves with live state, official results, and privacy', {
  skip: !enabled && 'Set Playwright module and Dev URL', timeout: 120000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    for (const width of [390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const requests = [];
      await page.route('**/api/**', route => {
        requests.push(route.request().url());
        return route.fulfill({ status: 403, body: '{}' });
      });
      await page.goto(`${base}/dev/cfp-simulation`);
      const watch = page.getByRole('region', { name: 'Games to Watch' });
      const scenario = page.getByRole('combobox', { name: 'Simulation scenario' });
      const state = page.getByRole('combobox', { name: 'Simulation game state' });
      const lock = page.getByRole('combobox', { name: 'Simulation contest lock' });
      await scenario.selectOption('exact-clinch');
      await watch.getByText('You can clinch first in this game.').waitFor();
      await lock.selectOption('before');
      await watch.waitFor({ state: 'hidden' });
      assert.equal(await watch.getByText(/clinch first/).count(), 0);
      await lock.selectOption('after');
      await state.selectOption('live');
      await watch.getByText('Live', { exact: true }).waitFor();
      await state.selectOption('provider_final');
      await watch.getByText('Final · Updating brackets', { exact: true }).waitFor();
      await state.selectOption('official_final');
      await watch.waitFor({ state: "hidden" });
      await scenario.selectOption('watch-upset');
      await watch.getByText(/stands alone/).first().waitFor();
      await watch.getByRole('combobox', { name: 'Recommendations for' }).selectOption('sim-entrant-1:1');
      assert.equal(await watch.getByText(/Casey’s bracket stands alone/).count(), 0);
      await scenario.selectOption('quiet');
      await watch.waitFor({ state: "hidden" });
      assert.ok(await page.locator('body').evaluate(element => element.scrollWidth <= innerWidth));
      assert.deepEqual(requests, []);
      await page.close();
    }
  } finally { await browser.close(); }
});
