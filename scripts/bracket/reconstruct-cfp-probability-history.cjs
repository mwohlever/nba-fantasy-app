/* eslint-disable @typescript-eslint/no-require-imports */
// Read-only by default. --apply appends explicitly labeled historical estimates
// to the first real history event. No contest, entry or result is modified.
const fs = require("node:fs");
const ts = require("typescript");
const { createHash } = require("node:crypto");
const { createClient } = require("@supabase/supabase-js");
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename,"utf8"),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText, filename);
const { firstPlaceHistoryMetrics } = require("../../lib/bracket/probabilityHistory.ts");
const { analyzeCompetitionProbability } = require("../../lib/bracket/competitionProbability.ts");
const { probabilityModelVersion, cfpMatchupVenue } = require("../../lib/bracket/probabilityModel.ts");
const { bracketTopologyFromRows } = require("../../lib/bracket/persistence.ts");
const { bracketScoringRulesFromSnapshot, validateBracketResults } = require("../../lib/bracket/scoring.ts");
const { implicationTeamName } = require("../../lib/bracket/implicationCopy.ts");
const { officialChampionshipTotal } = require("../../lib/bracket/ranking.ts");

const competitionId = 3;
const apply = process.argv.includes("--apply");
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const get = async (query,label) => { const result=await query; assert(!result.error, `${label} unavailable`); return result.data; };
const normalized = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g,"");
async function provider(path) {
  const response=await fetch("https://api.collegefootballdata.com"+path,{headers:{Authorization:"Bearer "+process.env.CFBD_API_KEY},signal:AbortSignal.timeout(20000)});
  assert(response.ok,`Historical provider request failed (${response.status})`);
  const remaining=response.headers.get("x-calllimit-remaining");
  if(remaining!==null) console.log("Provider calls remaining:",remaining);
  return response.json();
}
function ratingHash(snapshot) {
  return createHash("sha256").update(JSON.stringify([snapshot.modelVersion,snapshot.sport,snapshot.season,
    Object.entries(snapshot.teams).sort(([a],[b])=>a.localeCompare(b)).map(([id,r])=>[id,r.elo,r.games,r.scored,r.allowed])])).digest("hex");
}
async function main() {
  const [competition,games,teams,contests,existing,events] = await Promise.all([
    get(admin.from("bracket_competitions").select("id,season,sport_key,format_key,instance_key").eq("id",competitionId).single(),"Competition"),
    get(admin.from("bracket_games").select("*").eq("competition_id",competitionId).order("round_order").order("game_order"),"Games"),
    get(admin.from("bracket_competition_teams").select("seed,provider_team_id,display_name").eq("competition_id",competitionId),"Teams"),
    get(admin.from("bracket_contests").select("id,status,lock_at").eq("competition_id",competitionId),"Contests"),
    get(admin.from("bracket_probability_history").select("contest_id,event_id,input_key,provenance").in("contest_id",["c9d93539-009b-49b8-94f6-3ae7124ff425","af316d76-527a-4025-bde1-2ae0e6b1e786"]),"Existing history"),
    get(admin.from("bracket_probability_result_events").select("id,observed_at,result_state").eq("competition_id",competitionId).order("id"),"Result events"),
  ]);
  assert(competition.season===2026 && competition.sport_key==="college_football" && competition.format_key==="cfp" && competition.instance_key==="official","Unexpected competition identity");
  assert(teams.length===12 && games.length===11,"Unexpected tournament size");
  const topology=bracketTopologyFromRows(games);
  const kickoff=Math.min(...games.map(g=>Date.parse(g.scheduled_at)));
  assert(Number.isFinite(kickoff) && kickoff < Date.now(),"Invalid first kickoff");
  const names=Object.fromEntries(teams.map(t=>[String(t.provider_team_id),t.display_name]));
  const seeds=Object.fromEntries(teams.map(t=>[String(t.provider_team_id),t.seed]));
  const [data,directory]=await Promise.all([provider("/games?year=2026&seasonType=both&classification=fbs"),provider("/teams/fbs?year=2026")]);
  assert(Array.isArray(data)&&Array.isArray(directory),"Invalid provider data");
  assert(new Set(data.map(g=>g.id)).size===data.length,"Duplicate provider games");
  const ratings={};
  const prior=data.filter(g=>g.completed===true && Date.parse(g.startDate)<kickoff).sort((a,b)=>Date.parse(a.startDate)-Date.parse(b.startDate));
  for(const id of Object.keys(names)) {
    const identities=directory.filter(t=>String(t.id)===id);
    assert(identities.length===1 && normalized(identities[0].school)===normalized(implicationTeamName(names,id)),`Identity mismatch for team ${id}`);
    const played=prior.filter(g=>String(g.homeId)===id||String(g.awayId)===id);
    const last=played.at(-1);
    const elo=last&&(String(last.homeId)===id?last.homePostgameElo:last.awayPostgameElo);
    const scoring=played.filter(g=>g.homeClassification==="fbs"&&g.awayClassification==="fbs");
    assert(Number.isFinite(elo)&&scoring.length>=8,`Incomplete pre-kickoff ratings for team ${id}`);
    let scored=0,allowed=0;
    for(const g of scoring){
      assert(Number.isSafeInteger(g.homePoints)&&Number.isSafeInteger(g.awayPoints)&&g.homePoints>=0&&g.awayPoints>=0&&g.homePoints!==g.awayPoints,`Invalid pre-kickoff score for team ${id}`);
      const home=String(g.homeId)===id; scored+=home?g.homePoints:g.awayPoints;allowed+=home?g.awayPoints:g.homePoints;
    }
    ratings[id]={elo,scored,allowed,games:scoring.length};
  }
  const snapshot={sport:"college_football",season:2026,modelVersion:probabilityModelVersion,observedAt:new Date(kickoff).toISOString(),teams:ratings};
  const ratingKey=ratingHash(snapshot);
  // Check the frozen pregame rating against the independent game-level
  // pregame fields whenever the provider has populated those first-round games.
  let crossChecks=0;
  for(const game of games.filter(g=>g.round_key==="first_round")){
    const match=data.find(g=>String(g.id)===String(game.provider_event_id));
    assert(match && new Set([String(match.homeId),String(match.awayId)]).size===2 &&
      [game.source_a_team_id,game.source_b_team_id].every(id=>[String(match.homeId),String(match.awayId)].includes(id)),`First-round binding mismatch: ${game.game_key}`);
    for(const [id,elo] of [[String(match.homeId),match.homePregameElo],[String(match.awayId),match.awayPregameElo]]){
      if(Number.isFinite(elo)){assert(ratings[id].elo===elo,`Pregame Elo mismatch for team ${id}`);crossChecks++;}
    }
  }
  assert(crossChecks>=2,"No independent pregame rating checks");
  console.log("Verified field:",Object.keys(ratings).length,"cross-checked first-round Elo values:",crossChecks);
  const allFinal=games.filter(g=>g.status==="final"&&g.winner_team_id).sort((a,b)=>Date.parse(a.updated_at)-Date.parse(b.updated_at));
  assert(allFinal.every(g=>g.metadata?.bracket_scoring_synced_winner===g.winner_team_id),"Waiting for official scoring");
  for(const contest of contests){
    const cohort=await get(admin.from("bracket_entries").select("id,locked_at,picks_snapshot,rules_snapshot,tiebreaker_value").eq("contest_id",contest.id).eq("competition_id",competitionId),"Frozen cohort");
    if(!cohort.length){console.log("Empty contest skipped:",contest.id);continue;}
    assert(Date.parse(contest.lock_at)===kickoff && cohort.every(e=>e.locked_at&&Date.parse(e.locked_at)>=kickoff&&Date.parse(e.locked_at)<kickoff+60000&&e.picks_snapshot&&e.rules_snapshot),"Frozen cohort cannot be verified at first kickoff");
    const entries=cohort.map(e=>({id:Number(e.id),label:String(e.id),picks:e.picks_snapshot,rules:bracketScoringRulesFromSnapshot(e.rules_snapshot,topology),rulesSnapshot:e.rules_snapshot,frozenPrediction:e.tiebreaker_value}));
    const first=existing.filter(r=>r.contest_id===contest.id&&!r.input_key.startsWith("reconstructed:")).sort((a,b)=>a.event_id-b.event_id)[0];
    const anchor=first&&events.find(e=>e.id===first.event_id);
    if(apply) assert(anchor,"Wait for the first contemporaneous history snapshot before reconstruction.");
    const eligible=anchor?allFinal.filter(g=>anchor.result_state[g.game_key]?.winner===g.winner_team_id&&JSON.stringify(anchor.result_state[g.game_key]?.score)===JSON.stringify(g.metadata.bracket_official_result)):allFinal;
    if(anchor) assert(eligible.length===Object.keys(anchor.result_state).length,"Anchor contains superseded results; reconstruction paused.");
    const frames=[{asOf:new Date(kickoff).toISOString(),resultState:{}}];
    let state={};
    for(const g of eligible){
      const official=g.metadata.bracket_official_result;
      const match=data.find(row=>String(row.id)===String(g.provider_event_id));
      assert(official&&match&&match.completed===true&&String(match.homeId)===official.home_team_id&&String(match.awayId)===official.away_team_id&&match.homePoints===official.home_score&&match.awayPoints===official.away_score,`Historical final evidence mismatch: ${g.game_key}`);
      assert(g.updated_at&&Date.parse(g.updated_at)>=Date.parse(g.scheduled_at)&&Date.parse(g.updated_at)-kickoff<36*3600000,`Cannot verify early result chronology: ${g.game_key}`);
      state={...state,[g.game_key]:{winner:g.winner_team_id,score:official,round:g.round_key,roundSize:games.filter(other=>other.round_key===g.round_key).length}};
      frames.push({asOf:new Date(g.updated_at).toISOString(),resultState:state});
    }
    const rows=frames.map((frame,sequence)=>{
      const results=Object.fromEntries(Object.entries(frame.resultState).map(([id,value])=>[id,value.winner]));
      validateBracketResults(topology,results);
      const forecast=analyzeCompetitionProbability({topology,results,entries,poolState:"available",snapshot,officialTotal:officialChampionshipTotal([]),venue:(g,t)=>cfpMatchupVenue(g,t,seeds),now:Date.parse(frame.asOf)});
      assert(forecast.status==="available",`Historical calculation unavailable at stage ${sequence}`);
      assert(forecast.entries.length===entries.length&&Math.abs(forecast.entries.reduce((sum,e)=>sum+e.expectedShare,0)-1)<1e-9,`Invalid probability mass at stage ${sequence}`);
      return {contest_id:contest.id,event_id:anchor?.id,input_key:`reconstructed:${sequence}:${ratingKey}`,provenance:"archived_ratings",model_version:probabilityModelVersion,
        rating_inputs:{...snapshot,reconstruction:{...frame,sequence,ratingKey}},metrics:firstPlaceHistoryMetrics(forecast.entries)};
    });
    console.log(JSON.stringify({contestId:contest.id,entries:entries.length,stages:frames.map(f=>({asOf:f.asOf,completed:Object.keys(f.resultState).length})),mode:apply?"append":"read-only"}));
    if(apply){
      // Re-read the frozen cohort and the anchor so failed or stale validation
      // cannot append reconstructed estimates against a changed contest.
      const checked=await get(admin.from("bracket_entries").select("id,locked_at,picks_snapshot,rules_snapshot,tiebreaker_value").eq("contest_id",contest.id).eq("competition_id",competitionId),"Recheck frozen cohort");
      assert(JSON.stringify(checked.sort((a,b)=>a.id-b.id))===JSON.stringify(cohort.sort((a,b)=>a.id-b.id)),"Frozen cohort changed during reconstruction");
      await get(admin.from("bracket_probability_history").upsert(rows,{onConflict:"contest_id,event_id,input_key",ignoreDuplicates:true}),"Append reconstructed history");
    }
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
