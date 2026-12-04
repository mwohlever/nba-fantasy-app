/* eslint-disable @typescript-eslint/no-require-imports */
/** GET-only collection + offline review manifests. Deliberately has no apply mode or SQL. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
require('./lib/playerCenterRollout.cjs').registerTypescript();
const { prepareNbaCatalogRepair } = require('../lib/player-center/nbaCatalogRepair.ts');
const { normalizeIdentityName, normalizeIdentityTeam } = require('../lib/player-center/nbaIdentity.ts');
const { normalizeBulkSeasonPage, bulkSeasonUrl } = require('../lib/player-center/seasonFacts.ts');

async function getJson(url, headers = {}, fetcher = fetch, inspectResponse = () => {}) {
  const response = await fetcher(url, { method: 'GET', headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (!response.ok) throw new Error(`Read failed: ${new URL(url).hostname} HTTP ${response.status}`);
  inspectResponse(response);
  if (!response.body) throw new Error('Empty provider response');
  const reader = response.body.getReader(), chunks = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 6000000) { await reader.cancel(); throw new Error('Provider response exceeds diagnostic bound'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function nbaRows(payload, name) {
  const set = payload.resultSets?.find(s => s.name === name);
  if (!set || !Array.isArray(set.headers) || !Array.isArray(set.rowSet) || !set.rowSet.length || new Set(set.headers).size !== set.headers.length) throw new Error(`Incomplete NBA ${name} response`);
  return set.rowSet.map(row => {
    if (!Array.isArray(row) || row.length !== set.headers.length) throw new Error('Malformed NBA row');
    return Object.fromEntries(set.headers.map((h, i) => [h, row[i]]));
  });
}
function officialBirthDate(value) {
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  const m = String(value).match(/^([A-Z]{3}) (\d{2}), (\d{4})$/);
  if (!m || !months.includes(m[1])) return null;
  const date = `${m[3]}-${String(months.indexOf(m[1]) + 1).padStart(2, '0')}-${m[2]}`;
  return new Date(date).toISOString().slice(0, 10) === date ? date : null;
}
async function boundedMap(rows, fn) {
  const result = [];
  for (let i = 0; i < rows.length; i += 3) result.push(...await Promise.all(rows.slice(i, i + 3).map(fn)));
  return result;
}
async function collectSnapshot(season, env = process.env, fetcher = fetch) {
  if (!/^20\d{2}-\d{2}$/.test(season) || season !== `${season.slice(0,4)}-${String(Number(season.slice(0,4)) + 1).slice(-2)}`) throw new Error('Explicit NBA season required, e.g. 2026-27');
  const start = Number(season.slice(0, 4)), end = start + 1;
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Read-only database credentials unavailable');
  const db = async (table, select, extra = {}) => {
    const url = new URL(`/rest/v1/${table}`, env.NEXT_PUBLIC_SUPABASE_URL);
    url.search = new URLSearchParams({ select, limit: '1000', ...extra });
    let count;
    const rows = await getJson(url.href, { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, Prefer: 'count=exact' }, fetcher, response => {
      const match = response.headers.get('content-range')?.match(/\/(\d+)$/);
      if (!match) throw new Error('Database exact read count unavailable');
      count = Number(match[1]);
    });
    if (!Array.isArray(rows) || rows.length !== count || rows.length >= 1000) throw new Error('Database read incomplete or exceeded bounded cohort');
    return rows;
  };
  const nativeSource = `https://stats.nba.com/stats/playerindex?Historical=1&LeagueID=00&Season=${season}`;
  const nbaHeaders = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.nba.com/' };
  const [players, stored, nativePayload, teamPayload] = await Promise.all([
    db('players', 'id,name,nba_player_id,team_abbreviation,position_group,is_active', { order: 'id' }),
    db('nba_player_provider_identities', 'provider,provider_player_id,player_id,provider_name,resolution_status,resolution_method,evidence,is_locked,created_at,updated_at', { provider: 'eq.espn', order: 'provider_player_id' }),
    getJson(nativeSource, nbaHeaders, fetcher),
    getJson('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams?limit=50', {}, fetcher),
  ]);
  if (nativePayload.parameters?.Season !== season) throw new Error('Native roster season mismatch');
  const index = nbaRows(nativePayload, 'PlayerIndex');
  const nativeTeams = [...new Set(index.filter(r => r.ROSTER_STATUS === 1).map(r => r.TEAM_ID))];
  const teams = teamPayload.sports?.[0]?.leagues?.[0]?.teams?.map(t => t.team);
  if (nativeTeams.length !== 30 || !Array.isArray(teams) || teams.length !== 30 || new Set(teams.map(t => t.id)).size !== 30) throw new Error('Incomplete 30-team rosters');
  const nativeRosters = (await boundedMap(nativeTeams, async teamId => {
    const source = `https://stats.nba.com/stats/commonteamroster?LeagueID=00&Season=${season}&TeamID=${teamId}`;
    const p = await getJson(source, nbaHeaders, fetcher);
    if (p.parameters?.Season !== season || Number(p.parameters?.TeamID) !== teamId) throw new Error('NBA team roster scope mismatch');
    return nbaRows(p, 'CommonTeamRoster').map(r => {
      if (Number(r.TeamID) !== teamId || Number(r.SEASON) !== start) throw new Error('NBA roster row scope mismatch');
      return { ...r, source };
    });
  })).flat();
  if (new Set(nativeRosters.map(r => r.PLAYER_ID)).size !== nativeRosters.length) throw new Error('NBA roster duplicate IDs');
  const native = index.filter(r => r.ROSTER_STATUS === 1 || players.some(p => p.nba_player_id === r.PERSON_ID)).map(r => {
    const roster = nativeRosters.find(n => n.PLAYER_ID === r.PERSON_ID);
    if (r.ROSTER_STATUS === 1 && (!roster || roster.TeamID !== r.TEAM_ID || normalizeIdentityName(roster.PLAYER) !== normalizeIdentityName(`${r.PLAYER_FIRST_NAME} ${r.PLAYER_LAST_NAME}`))) throw new Error(`Native index/team roster disagreement: ${r.PERSON_ID}`);
    return { nbaPlayerId: r.PERSON_ID, name: `${r.PLAYER_FIRST_NAME} ${r.PLAYER_LAST_NAME}`, team: normalizeIdentityTeam(r.TEAM_ABBREVIATION), rostered: r.ROSTER_STATUS === 1,
      position: String(roster?.POSITION ?? r.POSITION ?? ''), dateOfBirth: roster ? officialBirthDate(roster.BIRTH_DATE) : null, rosterSource: roster?.source ?? null,
      firstSeason: Number(r.FROM_YEAR), draftYear: r.DRAFT_YEAR === null ? null : Number(r.DRAFT_YEAR) };
  });
  const espn = (await boundedMap(teams, async team => {
    if (!/^\d+$/.test(String(team.id)) || !team.abbreviation) throw new Error('Malformed ESPN team');
    const source = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${team.id}/roster`;
    const p = await getJson(source, {}, fetcher);
    if (!Array.isArray(p.athletes) || !p.athletes.length) throw new Error('Incomplete ESPN roster');
    return p.athletes.map(a => ({ espnPlayerId: String(a.id), name: a.displayName ?? a.fullName, team: normalizeIdentityTeam(team.abbreviation), source, dateOfBirth: a.dateOfBirth?.slice(0,10) ?? null }));
  })).flat();
  const fetchedAt = new Date().toISOString(), seasonFacts = [];
  let expectedCount, expectedPages, schema;
  for (let page = 1; page <= (expectedPages ?? 1); page++) {
    const p = normalizeBulkSeasonPage(await getJson(bulkSeasonUrl('nba', end, 'regular', page), {}, fetcher), 'nba', end, 'regular', page, fetchedAt);
    if (page === 1) { expectedCount = p.count; expectedPages = p.pages; schema = p.schema; }
    if (expectedPages > 10 || p.count !== expectedCount || p.pages !== expectedPages || p.schema !== schema) throw new Error('Bulk coverage changed or exceeds page bound');
    seasonFacts.push(...p.rows);
  }
  if (seasonFacts.length !== expectedCount) throw new Error('Bulk response incomplete');
  return { version: 1, season, fetchedAt, nativeSource, players, stored, native, espn, seasonFacts, completeness: { nbaTeams: 30, espnTeams: 30, databaseReadsComplete: true, bulkComplete: true } };
}
function artifacts(snapshot) {
  const plan = prepareNbaCatalogRepair(snapshot);
  const hash = crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return { ...plan, snapshotSha256: hash };
}
async function main(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--season', '--snapshot', '--out'].includes(argv[i]) || !argv[i + 1] || args[argv[i]]) throw new Error('Usage: --season YYYY-YY --out NEW_DIRECTORY [--snapshot FILE]; no apply mode');
    args[argv[i]] = argv[i + 1];
  }
  if (!args['--season'] || !args['--out']) throw new Error('Explicit --season and --out required');
  const output = path.resolve(args['--out']);
  if (fs.existsSync(output)) throw new Error('Output directory already exists; never overwrite review evidence');
  let snapshot;
  if (args['--snapshot']) snapshot = JSON.parse(fs.readFileSync(args['--snapshot'], 'utf8'));
  else { require('dotenv').config({ path: '.env.local', quiet: true }); snapshot = await collectSnapshot(args['--season']); }
  if (snapshot.season !== args['--season']) throw new Error('Snapshot season differs from requested season');
  const plan = artifacts(snapshot);
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'snapshot.json'), `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx' });
  fs.writeFileSync(path.join(output, 'manifest.json'), `${JSON.stringify(plan, null, 2)}\n`, { flag: 'wx' });
  fs.writeFileSync(path.join(output, 'dry-run.md'), `# NBA catalog repair dry run\n\nSeason: ${snapshot.season}; collected ${snapshot.fetchedAt}.\n\nSnapshot SHA-256: ${plan.snapshotSha256}\n\n**Review only. Nothing applied. Separate explicit data-application approval required.**\n\n| Measure | Count |\n|---|---:|\n${Object.entries(plan.summary).map(([k,v]) => `| ${k} | ${v} |`).join('\n')}\n\n## Birth-date discrepancies\n\nOfficial NBA roster DOB takes precedence when unique IDs, names and current teams corroborate identity. Both values remain in review evidence; existing mappings are unchanged.\n\n| Player | NBA ID | ESPN ID | Canonical NBA DOB | ESPN DOB | Existing mapping preserved |\n|---|---:|---:|---|---|---|\n${plan.birthDateDiscrepancies.map(r => `| ${r.name} | ${r.nbaPlayerId} | ${r.espnPlayerId} | ${r.canonicalDateOfBirth} | ${r.espnDateOfBirth} | ${r.existingMappingPreserved} |`).join('\n')}\n\n## Deferred records\n\n${plan.deferred.map(r => `- ${r.name} (NBA ${r.nbaId}, local ${r.localId ?? 'new'}): ${r.reason}`).join('\n')}\n\n## Application gates\n\n${plan.applicationRequirements.map(r => `- ${r}`).join('\n')}\n\nNo SQL or database executor is included. Original mapping seed and fixed-count rollout must not be used.\n`, { flag: 'wx' });
  console.log(JSON.stringify({ output, snapshotSha256: plan.snapshotSha256, ...plan.summary }));
}
module.exports = { collectSnapshot, artifacts, main, getJson, nbaRows, officialBirthDate };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
