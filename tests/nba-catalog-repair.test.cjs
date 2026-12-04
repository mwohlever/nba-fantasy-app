/* eslint-disable @typescript-eslint/no-require-imports */
const test = require('node:test');
const assert = require('node:assert/strict');
require('../scripts/lib/playerCenterRollout.cjs').registerTypescript();
const { prepareNbaCatalogRepair, nbaCatalogPosition } = require('../lib/player-center/nbaCatalogRepair.ts');
const { artifacts, collectSnapshot, getJson, officialBirthDate, main } = require('../scripts/prepare-nba-catalog-repair.cjs');
const fixture = require('./fixtures/nba-catalog-repair/identities.json');
const clone = x => structuredClone(x);
function input() {
  return { version: 1, season: '2026-27', fetchedAt: '2026-11-19T16:00:00Z', nativeSource: 'https://stats.nba.com/stats/playerindex?Historical=1&LeagueID=00&Season=2026-27',
    players: fixture.filter(r => r.local).map(r => clone(r.local)), stored: [], native: fixture.map(r => clone(r.native)), espn: fixture.map(r => clone(r.espn)),
    seasonFacts: fixture.map(r => ({sport:'nba', providerPlayerId:r.espn.espnPlayerId, season:2027, phase:'regular', gamesPlayed:10, stats:{points:100,rebounds:40,assists:30,steals:10,blocks:5,turnovers:15},source:'fixture',fetchedAt:'2026-11-19T16:00:00Z',freshness:'fresh',issues:[]})),
    completeness: { nbaTeams:30, espnTeams:30, databaseReadsComplete:true, bulkComplete:true } };
}
for (const name of ['Jaylen Brown','LaMelo Ball','Julius Randle','Tyler Herro']) test(name + ': stable native ID, current teams and DOB resolve stale stored team without updating it', () => {
  const s=input(), before=clone(s), plan=prepareNbaCatalogRepair(s), p=s.players.find(p=>p.name===name), n=s.native.find(n=>n.nbaPlayerId===p.nba_player_id);
  assert.notEqual(p.team_abbreviation,n.team);
  const m=plan.mappingInserts.find(m=>m.target.localId===p.id);
  assert.equal(m.target.nbaPlayerId,n.nbaPlayerId);assert.equal(m.provider_player_id,fixture.find(r=>r.local?.id===p.id).espn.espnPlayerId);
  assert.equal(m.dateOfBirth,n.dateOfBirth);assert.equal(m.needsApproval,true);assert.equal(plan.summary.catalogUpdates,0);assert.deepEqual(s,before);
});
test('additive rookies retain native IDs, default-generated canonical IDs and canonical position buckets',()=>{
  const p=prepareNbaCatalogRepair(input());assert.equal(p.catalogInserts.length,6);assert.equal(p.summary.rookieInserts,6);
  assert(p.catalogInserts.every(r=>!Object.hasOwn(r,'id') && r.is_active && ['G','F/C'].includes(r.position_group)));
  assert.equal(p.mappingInserts.filter(m=>m.target.localId===null).length,6);assert.equal(p.summary.verifiedAfterApproval,10);assert.equal(p.applicationApproved,false);
});
test('inactive rows preserved, never duplicated or automatically reactivated',()=>{
  const s=input(), r=fixture.find(r=>!r.local);s.players.push({id:999,name:r.native.name,nba_player_id:r.native.nbaPlayerId,position_group:'G',team_abbreviation:'OLD',is_active:false});
  const p=prepareNbaCatalogRepair(s);assert(!p.catalogInserts.some(p=>p.nba_player_id===r.native.nbaPlayerId));assert.equal(p.summary.inactiveRowsPreserved,1);assert(p.deferred.some(r=>r.reason==='existing_inactive_catalog_row_preserved'));
});
test('existing reviewed claims unchanged; repeated preparation does not propose existing mappings',()=>{
  const s=input(), p=prepareNbaCatalogRepair(s), m=p.mappingInserts.find(m=>m.target.localId!==null);
  const claim={provider:'espn',player_id:m.target.localId,provider_player_id:m.provider_player_id,resolution_status:'resolved',evidence:'historical evidence',is_locked:true};s.stored.push(claim);
  const next=prepareNbaCatalogRepair(s);assert.deepEqual(next.unchanged.providerIdentities,[claim]);assert(!next.mappingInserts.some(r=>r.provider_player_id===claim.provider_player_id));assert.equal(next.summary.mappingUpdates,0);assert.equal(next.summary.verifiedBefore,1);
});
test('name alone, absent DOB and suffix aliases never produce a proposed mapping',()=>{
  for(const mode of ['team','dob','suffix']) {const s=input();if(mode==='team')s.espn[0].team='XXX';if(mode==='dob')s.native[0].dateOfBirth=null;if(mode==='suffix')s.native[0].name+=' Jr.';
    if(mode==='team')assert.throws(()=>prepareNbaCatalogRepair(s),/conflict/i);else assert(!prepareNbaCatalogRepair(s).mappingInserts.some(m=>m.target.nbaPlayerId===s.native[0].nbaPlayerId));
  }
});
test('claimed provider IDs, duplicate native IDs and ambiguous names fail closed',()=>{
  const cases=[s=>s.stored.push({provider:'espn',player_id:999,provider_player_id:s.espn[0].espnPlayerId,resolution_status:'pending'}),s=>s.players.push({...s.players[0],id:999}),s=>s.espn.push({...s.espn[0],espnPlayerId:'9999999'})];
  for(const mutate of cases){const s=input();mutate(s);assert.throws(()=>prepareNbaCatalogRepair(s),/conflict|claimed|ambiguous/i);}
});
test('pending canonical claims are not overwritten',()=>{const s=input();s.stored.push({provider:'espn',player_id:s.players[0].id,provider_player_id:'999999',resolution_status:'blocked'});assert.throws(()=>prepareNbaCatalogRepair(s),/non-resolved claim/);});
test('missing/zero GP and missing scoring fields stay unverified, never zero-filled',()=>{
  const s=input();s.seasonFacts[0].gamesPlayed=null;s.seasonFacts[1].stats.turnovers=null;s.seasonFacts[2].gamesPlayed=0;s.seasonFacts.splice(3,1);
  const p=prepareNbaCatalogRepair(s);assert.equal(p.summary.verifiedAfterApproval,6);assert.equal(p.mappingInserts.filter(m=>!m.verifiedSeasonFacts).length,4);
});
test('wrong season, NFL data, failed source completeness and duplicate bulk IDs abort',()=>{
  for(const mutate of [s=>s.seasonFacts[0].season=2026,s=>s.seasonFacts[0].sport='nfl',s=>s.completeness.bulkComplete=false,s=>s.completeness.databaseReadsComplete=false,s=>s.seasonFacts.push(s.seasonFacts[0])]){const s=input();mutate(s);assert.throws(()=>prepareNbaCatalogRepair(s));}
});
test('future seasons and undrafted/delayed-debut rookies use same official-ID process',()=>{
  const s=input();s.season='2027-28';s.nativeSource=s.nativeSource.replace('2026-27','2027-28');s.seasonFacts.forEach(f=>f.season=2028);s.native.filter(n=>n.firstSeason===2026).forEach(n=>{n.firstSeason=2027;n.draftYear=null;});
  assert.equal(prepareNbaCatalogRepair(s).summary.rookieInserts,6);
});
test('unknown/mixed position needs explicit review; canonical buckets do not widen slot eligibility',()=>{
  assert.equal(nbaCatalogPosition('PG-SG'),'G');assert.equal(nbaCatalogPosition('F-C'),'F/C');assert.equal(nbaCatalogPosition('G-F'),null);
  const s=input();s.native.find(n=>!s.players.some(p=>p.nba_player_id===n.nbaPlayerId)).position='G-F';const p=prepareNbaCatalogRepair(s);assert.equal(p.catalogInserts.length,5);assert(p.deferred.some(r=>r.reason==='position_requires_review:G-F'));
});
test('snapshot digest detects drift; evidence and original records retained',()=>{const s=input(),a=artifacts(s),b=artifacts(clone(s));assert.equal(a.snapshotSha256,b.snapshotSha256);s.players[0].team_abbreviation='NEW';assert.notEqual(artifacts(s).snapshotSha256,a.snapshotSha256);});
test('collector is GET only, rejects database failure and provider failure without publishing partial evidence',async()=>{
  const calls=[];await assert.rejects(()=>collectSnapshot('2026-27',{NEXT_PUBLIC_SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'not-a-real-key'},async(url,opts)=>{calls.push({url,method:opts.method});return new Response('{}',{status:503});}));assert(calls.length>0);assert(calls.every(c=>c.method==='GET'));
  await assert.rejects(()=>getJson('https://example.test',{},async()=>new Response('{}',{status:429})),/429/);
});
test('CLI rejects apply flags and output overwrite before network access',async()=>{await assert.rejects(()=>main(['--apply','yes']),/no apply/);await assert.rejects(()=>main(['--season','2026-27','--out','docs']),/already exists/);});
test('official birth dates parsed explicitly',()=>{assert.equal(officialBirthDate('NOV 16, 2006'),'2006-11-16');assert.equal(officialBirthDate('garbage'),null);});

test('NBA DOB precedence records both values without weakening unique-ID/name/team requirements',()=>{
  const s=input();s.espn[0].dateOfBirth='2000-01-01';const before=clone(s),p=prepareNbaCatalogRepair(s);
  const m=p.mappingInserts.find(m=>m.target.nbaPlayerId===s.native[0].nbaPlayerId);
  assert.equal(m.dateOfBirth,s.native[0].dateOfBirth);assert.match(m.evidence,/takes precedence/);
  assert.equal(p.birthDateDiscrepancies[0].espnDateOfBirth,'2000-01-01');assert.equal(p.birthDateDiscrepancies[0].canonicalDateOfBirth,s.native[0].dateOfBirth);assert.deepEqual(s,before);
  s.espn[0].team='XXX';assert.throws(()=>prepareNbaCatalogRepair(s),/conflict/);
});
test('existing verified identity with a DOB discrepancy is preserved byte-for-byte',()=>{
  const s=input();s.espn[0].dateOfBirth='2000-01-01';const claim={provider:'espn',player_id:s.players[0].id,provider_player_id:s.espn[0].espnPlayerId,resolution_status:'resolved',evidence:'historical reviewed evidence',is_locked:true};s.stored.push(claim);
  const p=prepareNbaCatalogRepair(s);assert.deepEqual(p.unchanged.providerIdentities,[claim]);assert(p.birthDateDiscrepancies[0].existingMappingPreserved);assert(!p.mappingInserts.some(m=>m.provider_player_id===claim.provider_player_id));
});
test('response size is bounded while streaming; database truncation or missing exact count fails closed',async()=>{
  await assert.rejects(()=>getJson('https://example.test',{},async()=>new Response(' '.repeat(6000001))),/bound/);
  for(const headers of [{},{'content-range':'0-0/5'}]) {
    await assert.rejects(()=>collectSnapshot('2026-27',{NEXT_PUBLIC_SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test'},async()=>new Response('[]',{headers})),/count unavailable|incomplete/);
  }
});
test('retained production snapshot reconciles approved DOB examples, all rookie additions and coverage',()=>{
  const s=require('../docs/diagnostics/nba-catalog-repair-ready-20261119/snapshot.json'),p=prepareNbaCatalogRepair(s);
  assert.equal(p.summary.existingPlayerMappingInserts,102);assert.equal(p.summary.rookieInserts,74);assert.equal(p.summary.mappingUnchanged,367);
  assert.equal(p.summary.verifiedBefore,310);assert.equal(p.summary.verifiedAfterApproval,464);assert.equal(p.summary.activeCatalogAfterApproval,608);
  const expected={'Michael Ajayi':'2003-06-23','Cameron Carr':'2004-11-24','Zach Edey':'2002-05-14','Johnny Furphy':'2004-12-08'};
  for(const [name,dob]of Object.entries(expected)){const row=p.birthDateDiscrepancies.find(r=>r.name===name);assert.equal(row.canonicalDateOfBirth,dob);assert.equal(row.existingMappingPreserved,['Zach Edey','Johnny Furphy'].includes(name));}
  for(const name of ['Darius Acuff Jr.','Darryn Peterson','Yaxel Lendeborg','Cameron Boozer','AJ Dybantsa','Brayden Burries']){const n=s.native.find(n=>n.name===name),m=p.mappingInserts.find(m=>m.target.nbaPlayerId===n.nbaPlayerId);assert(p.catalogInserts.some(p=>p.nba_player_id===n.nbaPlayerId));assert(m.verifiedSeasonFacts);}
  assert.equal(p.summary.catalogUpdates,0);assert.equal(p.summary.mappingUpdates,0);assert.equal(p.summary.conflicts,0);
});
