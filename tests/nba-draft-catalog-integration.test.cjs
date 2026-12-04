/* eslint-disable @typescript-eslint/no-require-imports */
const assert=require('node:assert/strict'),test=require('node:test'),Module=require('node:module');
require('../scripts/lib/playerCenterRollout.cjs').registerTypescript();
const capture=require('../docs/diagnostics/nba-draft-browser-integration-20261119.json');
const original=Module._load;Module._load=function(name,parent,...args){if(name==='server-only')return{};if(parent?.filename.endsWith('/player-center/repository.server.ts')&&name==='../supabaseAdmin')return{supabaseAdmin:{}};return original.call(this,name,parent,...args);};
const {SupabaseCenterRepository}=require('../lib/player-center/repository.server.ts');Module._load=original;
const {PlayerCenterService}=require('../lib/player-center/service.ts');
function fixture({missingField=false,collision=false}={}){
 const players=capture.sample.map(p=>({id:p.playerId,name:p.name,nba_player_id:Number(p.nbaId),position_group:p.position,is_active:true}));players.push({id:99999,name:'Eligible unknown',nba_player_id:99999,position_group:'G',is_active:true});
 const maps=capture.sample.map(p=>({provider:'espn',provider_player_id:p.espnId,player_id:p.playerId,provider_name:p.name,resolution_status:'resolved',resolution_method:'reviewed_provider_evidence',evidence:'Reviewed public identity captured by read-only application catalog check',is_locked:true}));if(collision)maps.push({...maps[0],player_id:99999});
 const db={from(table){const data=table==='players'?players:maps;const q={select:()=>q,order:()=>q,range:async(a,b)=>({data:data.slice(a,b+1),error:null}),insert(){throw Error('WRITE FORBIDDEN');},update(){throw Error('WRITE FORBIDDEN');},delete(){throw Error('WRITE FORBIDDEN');}};return q;}};
 const repository=new SupabaseCenterRepository(db),at=capture.checkedAt;
 const service=new PlayerCenterService(repository,{bulkSeason:async()=>({freshness:'fresh',fetchedAt:at,error:null,value:capture.sample.map((p,i)=>({sport:'nba',providerPlayerId:p.espnId,season:2027,phase:'regular',gamesPlayed:p.seasonGp,stats:{...p.totals,...(missingField&&i===0?{turnovers:null}:{})},source:'captured NBA public season totals',fetchedAt:at,freshness:'fresh',issues:[]}))})},()=>Date.parse(at));
 const query={sport:'nba',season:2027,metric:'fantasy_points',ascending:false,eligiblePlayerIds:players.map(p=>p.id),scoring:{sport:'nba',basis:'league_settings',settings:capture.settings}};
 return{repository,service,query};
}
test('seven repaired veteran/rookie identities flow through the actual repository and published-season scorer',async()=>{
 const {repository,service,query}=fixture(),catalog=await repository.catalog('nba'),result=await service.seasonCatalog(query);
 for(const expected of capture.sample){const p=catalog.players.find(p=>p.playerId===expected.playerId);assert.equal(p.identity,'resolved');assert.equal(p.providerPlayerId,expected.espnId);assert.equal(p.nativePlayerId,expected.nbaId);const row=result.players.find(r=>r.player.playerId===p.playerId);assert.equal(row.summary.basis,'published_season');assert.ok(Math.abs(row.observedAverage-expected.fpPerGame)<1e-9);assert.equal(row.summary.expectedGames,expected.seasonGp);}
 assert.equal(result.players.at(-1).player.name,'Eligible unknown');assert.equal(result.players.at(-1).observedAverage,null);
 const ascending=await service.seasonCatalog({...query,ascending:true});assert.equal(ascending.players.at(-1).player.name,'Eligible unknown');const values=ascending.players.filter(p=>p.observedAverage!==null).map(p=>p.observedAverage);assert.deepEqual(values,[...values].sort((a,b)=>a-b));
});
test('frozen NBA scoring overrides use the canonical scorer and GP, retaining turnover penalties',async()=>{
 const {service,query}=fixture(),result=await service.seasonCatalog({...query,scoring:{sport:'nba',basis:'slate_snapshot',settings:{sport:'nba',scoring:{points:2}}}});
 for(const row of result.players.filter(r=>r.observedAverage!==null)){const p=capture.sample.find(p=>p.playerId===row.player.playerId);assert.ok(Math.abs(row.observedAverage-(p.fpPerGame+p.totals.points/p.seasonGp))<1e-9);}
});
test('missing required season fields and conflicting ESPN claims remain null rather than borrowing another player’s totals',async()=>{
 for(const options of [{missingField:true},{collision:true}]){const {service,query}=fixture(options),r=await service.seasonCatalog(query);assert.equal(r.players.find(r=>r.player.playerId===capture.sample[0].playerId).observedAverage,null);}
});
