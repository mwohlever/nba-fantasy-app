/* eslint-disable @typescript-eslint/no-require-imports */
// Explicit live evaluation entry point. Run only after approving genuine API
// requests, against the fictional fixture and an isolated local usage ledger.
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { randomUUID } = require("node:crypto");
const ts = require("typescript");

if (process.argv[2] !== "--live" || !/^\d{4,5}$/.test(process.argv[3] ?? "")) {
  console.log("Usage after explicit live-test approval: node --env-file=.env.local scripts/bracket/ask-bracket-live-eval.cjs --live <isolated-postgres-port>");
  process.exit(0);
}
const port = process.argv[3];
const root = path.resolve(__dirname,"../..");
const exec = promisify(execFile);
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename,"utf8"),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText,filename);
const originalLoad = Module._load;
Module._load = function(name,parent,main) {
  if(name==="server-only") return {};
  return originalLoad.call(this,name,parent,main);
};
const { openAiProvider } = require(path.join(root,"lib/bracket/assistant/provider.server.ts"));
Module._load = originalLoad;
const { assistantConfig, assistantLimits } = require(path.join(root,"lib/bracket/assistant/config.ts"));
const { createAssistantTools } = require(path.join(root,"lib/bracket/assistant/tools.ts"));
const { runAssistantTurn } = require(path.join(root,"lib/bracket/assistant/conversation.ts"));
const sim = require(path.join(root,"lib/bracket/simulation.ts"));

async function sql(statement) {
  const result = await exec("psql",["-h","127.0.0.1","-p",port,"-d","postgres","-qAt","-v","ON_ERROR_STOP=1","-c",statement]);
  return result.stdout.trim();
}
async function main() {
  const config = assistantConfig({...process.env,ASK_BRACKET_ENABLED:"true"});
  if(!config) throw Error("Configure the local OpenAI key, model and context secret first.");
  if(await sql("select to_regprocedure('public.fixture_reserve(integer,integer,integer,bigint,bigint,bigint,integer,integer,integer)') is not null")!=="t") throw Error("The selected database is not the isolated assistant fixture.");
  const modelCheck=await fetch(`https://api.openai.com/v1/models/${config.model}`,{
    headers:{Authorization:`Bearer ${config.apiKey}`}, cache:"no-store", redirect:"error", signal:AbortSignal.timeout(10000),
  });
  if(!modelCheck.ok) throw Error("Selected model is not accessible with this key. Check model and permissions.");
  const recheck=process.argv.includes("--style-recheck");
  const ownerCheck=process.argv.includes("--style-owner");
  const style=process.argv.includes("--style") || recheck || ownerCheck;
  const alreadyCharged=Number(await sql("select coalesce(sum(charged_micros),0) from public.bracket_assistant_usage"));
  const tournamentCap=Math.min(config.tournamentCap,style ? alreadyCharged+95000 : 250000);
  const monthlyCap=Math.min(config.monthlyCap,250000);
  const userId="22222222-2222-2222-2222-222222222222";
  const contestId="00000000-0000-0000-0000-000000000001";
  let {state}=sim.loadSimulationPreset("probability-eleven");
  function makeTools() {
  const brackets=sim.simulationEntriesFor(state).map(entry=>({...entry,ref:"entry:"+entry.id,accountOwner:entry.id===1,managed:entry.id===3}));
  return createAssistantTools({
    contestId,groupId:"fictional-group",format:"cfp",readAt:new Date().toISOString(),resultsVersion:String(state.revision),
    pool:"available",topology:sim.simulationTopology,results:state.results,officialTotal:null,teams:sim.simulationTeams,
    games:sim.simulationTopology.games.map(game=>({gameKey:game.id,status:state.results[game.id]?"final":"scheduled",scheduledAt:null})),
    brackets,forecast:sim.simulationForecast(state,sim.simulationTopology.games.map(game=>game.id),false,"available"),
    history:sim.simulationProbabilityHistory(state),
  },{viewedBracket:"entry:2",game:"r1-1"});
  }
  let tools=makeTools();
  const provider=openAiProvider(config.apiKey,config.model,config.serviceTier);
  const followups = process.argv.includes("--followups");
  const prior=recheck ? [{question:"Who picked River Rebels?",calls:[{tool:"find_picks",team:"River Rebels",game:"r1-1"}]}] : followups ? [{ question: "Who picked River Rebels?", calls: [{tool:"find_picks",team:"River Rebels",game:"r1-1"}] }] : [];
  let index=0;
  for(const question of (ownerCheck ? ["Who should I root for tonight?"] : recheck ? ["What about me?","Who should I root for tonight?","Why did my chances go down?"] : style ? ["Do I have a chance to win the bracket?","Who picked River Rebels?","What about me?","Who should I root for tonight?","Why did my chances go down?","Can I still finish third?","What about Jordan?"] : followups ? ["Which of them benefits most if they win?","And what about me?"] : ["Who picked River Rebels?","Which of them benefits most if they win?","And what about me?"])){
    if(style && index===(recheck ? 2 : 4)) {
      state=sim.transitionSimulation(state,"r1-1","official_final","sim-team-9");
      tools=makeTools();
    }
    if(style && index===5) await new Promise(resolve=>setTimeout(resolve,61000));
    index++;
    const requestId=randomUUID();
    const admission=JSON.parse(await sql(`select public.reserve_bracket_assistant_usage('${requestId}','${userId}','${contestId}','${config.model}',${config.reserve},${tournamentCap},${monthlyCap},5,20,1000)`));
    if(admission.status!=="reserved") throw Error("Local evaluation usage limit reached.");
    const start=Date.now();
    const result=await runAssistantTurn({tools,viewedBracket:"entry:2",currentGame:"r1-1",question,prior:prior.slice(-2),config,provider,
      signal:AbortSignal.timeout(assistantLimits.timeoutMs),verifyCurrent:async()=>true});
    const u=result.usage;
    const outcome=u.uncertain?"uncertain":result.kind==="unsupported"?"failed":"completed";
    if(await sql(`select public.settle_bracket_assistant_usage('${requestId}','${userId}',${u.charged},${u.reported},${u.inputTokens},${u.outputTokens},${u.countTokens},${u.calls},'${outcome}')`)!=="t") throw Error("Local usage reconciliation failed.");
    console.log(JSON.stringify({question,answer:result.text,toolCalls:result.turn.calls,seconds:(Date.now()-start)/1000,usage:u},null,2));
    if(result.kind==="unsupported" && !style) break;
    prior.push(result.turn);
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
