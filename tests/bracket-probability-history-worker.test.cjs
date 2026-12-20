/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const test = require("node:test");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename,"utf8"),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText, filename);
const sim = require("../lib/bracket/simulation.ts");
const { probabilityModelVersion } = require("../lib/bracket/probabilityModel.ts");
const now = new Date().toISOString();
const fixture = sim.loadSimulationPreset("probability-start").state;
const ids = Object.fromEntries(sim.simulationTopology.games.map((game,i)=>[game.id,i+1]));
const gameRows = sim.simulationTopology.games.map(game=>({
  id:ids[game.id],competition_id:1,game_key:game.id,round_key:game.roundKey,round_order:game.roundOrder,game_order:game.gameOrder,
  source_a_team_id:game.sources[0].teamId??null,source_a_game_id:ids[game.sources[0].gameId]??null,
  source_b_team_id:game.sources[1].teamId??null,source_b_game_id:ids[game.sources[1].gameId]??null,
  status:"scheduled",winner_team_id:null,metadata:{},scheduled_at:"2020-12-19T00:00:00Z",
}));
const teamRows=sim.simulationTeams.map(team=>({competition_id:1,seed:team.seed,provider_team_id:team.providerTeamId,display_name:team.displayName}));
const entries=sim.simulationEntriesFor(fixture);
const db={
  bracket_competitions:[{id:1,season:2026,sport_key:"college_football",format_key:"cfp",instance_key:"official"}],
  bracket_games:gameRows, bracket_competition_teams:teamRows,
  bracket_contests:[{id:"a",competition_id:1,status:"locked",lock_at:now},{id:"b",competition_id:1,status:"locked",lock_at:now}],
  bracket_entries:["a","b"].flatMap((contest,index)=>entries.map(entry=>({id:entry.id+index*10,contest_id:contest,competition_id:1,locked_at:now,
    picks_snapshot:entry.picks,rules_snapshot:{...entry.rulesSnapshot,scoring:{roundPoints:entry.rules}},tiebreaker_value:entry.frozenPrediction}))),
  bracket_probability_result_events:[], bracket_probability_history:[],
};
let rating = {sport:"college_football",season:2026,modelVersion:probabilityModelVersion,observedAt:now,
  teams:Object.fromEntries(sim.simulationTeams.map(team=>[team.providerTeamId,{elo:1900-45*team.seed,games:12,scored:360,allowed:240}]))};
let failInsert=false;
let providerCalls=0;
const admin={
  from(table) {
    let filtered=db[table], orders=[], max;
    const query={
      select:()=>query,eq:(key,value)=>{filtered=filtered.filter(row=>row[key]===value);return query;},
      not:(key,operator,value)=>{filtered=filtered.filter(row=>!String(row[key]).startsWith(value.slice(0,-1)));return query;},
      lte:(key,value)=>{filtered=filtered.filter(row=>row[key]<=value);return query;},
      order:(key,options)=>{orders.push([key,options?.ascending!==false]);return query;},
      limit:(value)=>{max=value;return query;},
      single:async()=>({data:filtered[0],error:null}),
      maybeSingle:async()=>({data:rows()[0]??null,error:null}),
      upsert:async(row)=>{
        if(failInsert){failInsert=false;return {error:new Error("write interrupted")};}
        if(!db[table].some(existing=>existing.contest_id===row.contest_id&&existing.event_id===row.event_id&&existing.input_key===row.input_key))
          db[table].push({...structuredClone(row),recorded_at:new Date().toISOString(),bracket_probability_result_events:db.bracket_probability_result_events.find(event=>event.id===row.event_id)});
        return {error:null};
      },
      then:(resolve,reject)=>Promise.resolve({data:rows(),error:null}).then(resolve,reject),
    };
    function rows(){return [...filtered].sort((a,b)=>{for(const [key,asc] of orders){if(a[key]!==b[key])return (a[key]>b[key]?1:-1)*(asc?1:-1);}return 0;}).slice(0,max);}
    return query;
  },
  rpc:async()=>({data:captureEvent().id,error:null}),
};
function captureEvent(){
  const result_state=Object.fromEntries(gameRows.flatMap(game=>game.status==="final"?[[game.game_key,{winner:game.winner_team_id,score:game.metadata.bracket_official_result??null}]]:[]));
  let event=db.bracket_probability_result_events.at(-1);
  if(!event||JSON.stringify(event.result_state)!==JSON.stringify(result_state)){
    event={competition_id:1,id:db.bracket_probability_result_events.length+1,observed_at:new Date().toISOString(),result_state};db.bracket_probability_result_events.push(event);
  }
  return event;
}
const originalLoad=Module._load;
Module._load=function(name,parent,main){
  if(name==="server-only") return {};
  if(name==="@/lib/supabaseAdmin") return {supabaseAdmin:admin};
  if(name==="./contestProbability.server") return {loadContestRatingInputs:async()=>{providerCalls++;return structuredClone(rating);}};
  return originalLoad.call(this,name,parent,main);
};
const {captureProbabilityHistory,readProbabilityHistory}=require("../lib/bracket/probabilityHistory.server.ts");
Module._load=originalLoad;

test("leased history worker handles retries, scoring readiness, rating refreshes, result correction and contest isolation",async()=>{
  await captureProbabilityHistory(1);
  assert.equal(db.bracket_probability_history.length,2);
  await captureProbabilityHistory(1);
  assert.equal(db.bracket_probability_history.length,2);
  assert.equal(providerCalls,1); // recent verified ratings need no new cache lookup
  gameRows[0].status="final";gameRows[0].winner_team_id="sim-team-9";
  captureEvent();
  await captureProbabilityHistory(1);
  assert.equal(db.bracket_probability_history.length,2);
  gameRows[0].metadata.bracket_scoring_synced_winner="sim-team-9";
  failInsert=true;
  await assert.rejects(captureProbabilityHistory(1),/write interrupted/);
  assert.equal(db.bracket_probability_history.length,2);
  await captureProbabilityHistory(1);
  assert.equal(db.bracket_probability_history.length,4);
  gameRows[0].winner_team_id="sim-team-8";gameRows[0].metadata.bracket_scoring_synced_winner="sim-team-8";
  captureEvent();
  await captureProbabilityHistory(1);
  assert.equal(db.bracket_probability_history.length,6);
  const realNow = Date.now;
  Date.now = () => realNow() + 25*60*60*1000;
  try {
    const previousRating = rating;
    rating = null;
    await captureProbabilityHistory(1);
    assert.equal(db.bracket_probability_history.length,6); // failed refresh preserves prior history
    rating={...previousRating,observedAt:new Date(Date.now()).toISOString(),teams:{...previousRating.teams,"sim-team-1":{...previousRating.teams["sim-team-1"],elo:2000}}};
    await captureProbabilityHistory(1);
    assert.equal(db.bracket_probability_history.length,8);
  } finally { Date.now = realNow; }
  const a=await readProbabilityHistory("a",entries.map(entry=>entry.id));
  const b=await readProbabilityHistory("b",entries.map(entry=>entry.id+10));
  assert.equal(a.length,4);assert.equal(b.length,4);
  assert.ok(a.every(point=>point.entries.every(entry=>!Object.hasOwn(entry,"top2")&&!Object.hasOwn(entry,"top3"))));
  assert.equal(a.at(-1).provenance,"rating_refresh");
  assert.deepEqual(await readProbabilityHistory("a",entries.map(entry=>entry.id+10)),[]);
  const anchor=db.bracket_probability_history.find(row=>row.contest_id==="a");
  db.bracket_probability_history.push({...structuredClone(anchor),input_key:"reconstructed:0:historical",provenance:"archived_ratings",
    recorded_at:new Date(Date.now()+1000).toISOString(),rating_inputs:{...anchor.rating_inputs,reconstruction:{asOf:now,sequence:0,resultState:{},ratingKey:"historical"}}});
  const reconstructed=await readProbabilityHistory("a",entries.map(entry=>entry.id));
  assert.equal(reconstructed[0].provenance,"reconstructed");
  assert.deepEqual(reconstructed[0].resultState,{});
  assert.equal(reconstructed.at(-1).provenance,"rating_refresh");
  await captureProbabilityHistory(1);
  assert.equal(db.bracket_probability_history.length,9);
});
