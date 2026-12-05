/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const test = require('node:test');
const modulePath = process.env.FOOTBALL_BROWSER_MODULE;
const base = process.env.BRACKET_DEV_BROWSER_URL;

test('official CFP administration checks a saved ESPN binding and confirms a winner correction', {
  skip: !(modulePath && base) && 'Set Chromium and Dev URL', timeout: 60000,
}, async () => {
  const browser = await require(modulePath).chromium.launch();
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
