/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const test = require('node:test');
const modulePath = process.env.FOOTBALL_BROWSER_MODULE;
const base = process.env.BRACKET_DEV_BROWSER_URL;

test('official CFP administration checks a saved ESPN binding and confirms a winner correction', {
  skip: !(modulePath && base) && 'Set Chromium and Dev URL', timeout: 60000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    // The local auth fixture backs the server-rendered admin layout.
    await page.context().addCookies([{ name: "nba_fantasy_session", value: "fixture-session", url: base }]);
    const writes = [];
    const game = {
      key: 'r1-1', round: 'first_round', sources: ['Seed 8', 'Seed 9'],
      kickoff: '2026-12-19T01:00:00Z', eventId: '123456', site: 'Campus',
      result: {
        winner: 'home', updatedAt: '2026-12-19T04:00:00Z',
        teams: [{ id: 'home', name: 'River Rebels' }, { id: 'away', name: 'Lake Lions' }],
        homeTeamId: 'home', homeScore: 24, awayScore: 17, updating: false,
      },
    };
    await page.route('**/api/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      let body = {};
      if (url.pathname === '/api/admin/bracket-challenge') body = {
        groupName: 'Fixture Group', leagueId: 'fixture', canCreateTest: true, tournaments: [], contests: [],
      };
      if (url.pathname.endsWith('/bracket-challenge/official')) {
        if (request.method() === 'POST') {
          writes.push(request.postDataJSON());
          game.result.winner = 'away';
          game.result.homeScore = 24;
          game.result.awayScore = 31;
          game.result.updating = true;
        }
        body = { scoringPending: game.result.updating, competition: { id: 1, status: 'open' }, seeded: 12, games: [{
          ...game, binding: url.searchParams.has('verifyBindings') ? { status: 'valid', matchup: 'Lake Lions vs. River Rebels' } : null,
        }] };
      }
      await route.fulfill({ json: body });
    });
    await page.goto(`${base}/admin/bracket-challenge`);
    await page.getByRole('button', { name: 'Check saved ESPN bindings' }).click();
    await page.getByText(/Teams match.*ESPN lists Lake Lions/).waitFor();
    await page.getByRole('button', { name: 'Correct final', exact: true }).click();
    await page.getByLabel('Away final score', { exact: false }).fill('31');
    page.once('dialog', async (dialog) => {
      assert.match(dialog.message(), /reverse the recorded winner for both Groups/);
      await dialog.accept();
    });
    await page.getByRole('button', { name: 'Review and save correction' }).click();
    await page.getByText(/Correction saved/).waitFor();
    await page.getByRole('region', { name: 'Official result corrections' }).getByText(/Updating brackets/).waitFor();
    assert.deepEqual(writes, [{
      action: 'correctResult', gameKey: 'r1-1', updatedAt: '2026-12-19T04:00:00Z',
      homeTeamId: 'home', homeScore: 24, awayScore: 31, confirmCorrection: true, confirmWinnerChange: true,
    }]);
    assert.ok(await page.locator('body').evaluate(element => element.scrollWidth <= innerWidth));
  } finally { await browser.close(); }
});

test('official CFP discovery reviews and saves a batch without changing existing bindings on search', {
  skip: !(modulePath && base) && 'Set Chromium and Dev URL', timeout: 60000,
}, async () => {
  const browser = await require(modulePath).chromium.launch({ executablePath: process.env.BRACKET_CHROMIUM_PATH });
  try {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.context().addCookies([{ name: 'nba_fantasy_session', value: 'fixture-session', url: base }]);
      const kickoff = '2027-01-01T22:00:00Z';
      const games = ['qf-1', 'sf-1', 'final'].map((key, i) => ({
        key, round: 'quarterfinal', sources: ['Seed 1', 'Winner of r1-1'],
        kickoff, eventId: i ? null : '101', site: 'Fixture Bowl', bindingEditable: true,
      }));
      const events = ['102', '103', '104'].map(id => ({
        id, kickoff, title: id === '103' ? 'College Football Playoff Semifinal at the Fixture Bowl with teams to be determined' : 'ESPN fixture game',
      }));
      const writes = [];
      await page.route('**/api/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        let body = {};
        if (url.pathname === '/api/admin/bracket-challenge') body = { canCreateTest: true, tournaments: [], contests: [] };
        if (url.pathname.endsWith('/bracket-challenge/official')) {
          if (request.method() === 'POST') {
            writes.push(request.postDataJSON());
            for (const change of writes.at(-1).schedule) games.find(game => game.key === change.game_key).eventId = change.event_id;
          }
          body = url.searchParams.has('discoverBindings') ? { events, matches: {
            'qf-1': { status: 'confident', candidates: [{ eventId: '102', evidence: ['Both teams match'] }] },
            'sf-1': { status: 'review', candidates: [{ eventId: '103', evidence: ['Bowl matches'] }] },
            final: { status: 'unavailable', candidates: [] },
          } } : { competition: { id: 1, status: 'open' }, seeded: 12, games };
        }
        await route.fulfill({ json: body });
      });
      await page.goto(`${base}/admin/bracket-challenge`);
      await page.getByRole('button', { name: 'Find ESPN Games' }).click();
      await page.getByText('Confident match', { exact: true }).waitFor();
      await page.getByText('Possible matches · review needed').waitFor();
      await page.getByText('No matching ESPN event available').waitFor();
      assert.equal(await page.getByLabel('ESPN event ID (optional)').first().inputValue(), '101');
      assert.equal(writes.length, 0);
      assert.ok(await page.locator('body').evaluate(element => element.scrollWidth <= innerWidth));
      await page.getByLabel('ESPN event for qf-1').selectOption('102');
      assert.equal(await page.getByLabel('ESPN event for sf-1').locator('option[value="102"]').count(), 0);
      await page.getByLabel('ESPN event for sf-1').selectOption('103');
      await page.getByLabel('ESPN event for final').selectOption('104');
      await page.getByRole('button', { name: 'Apply selected ESPN events' }).click();
      assert.equal(writes.length, 0);
      page.once('dialog', async dialog => {
        assert.match(dialog.message(), /Change the saved ESPN bindings for qf-1/);
        await dialog.accept();
      });
      await page.getByRole('button', { name: 'Save ESPN bindings' }).click();
      await page.getByText('ESPN event bindings saved.').waitFor();
      assert.deepEqual(writes[0].schedule.map(({ game_key, event_id, expected_event_id }) =>
        [game_key, event_id, expected_event_id]), [
        ['qf-1', '102', '101'], ['sf-1', '103', null], ['final', '104', null],
      ]);
      await page.close();
    }
  } finally { await browser.close(); }
});
