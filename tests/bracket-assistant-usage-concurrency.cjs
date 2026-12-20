/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const query = promisify(execFile);

async function main() {
  const port = process.argv[2];
  if (!port || !/^\d{4,5}$/.test(port)) throw Error("Specify the disposable PostgreSQL port after loading bracket-assistant-usage.sql.");
  async function sql(statement) {
    const result = await query("psql", ["-h","127.0.0.1","-p",port,"-d","postgres","-qAt","-v","ON_ERROR_STOP=1","-c",statement]);
    return result.stdout.trim();
  }
  // The fixture helper exists only in the isolated SQL test, never production.
  assert.equal(await sql("select to_regprocedure('public.fixture_reserve(integer,integer,integer,bigint,bigint,bigint,integer,integer,integer)') is not null"),"t");
  await sql("truncate public.bracket_assistant_usage");
  const acrossGroups = await Promise.all(Array.from({length:8},(_,i)=>sql(`select fixture_reserve(${100+i},${100+i},${i%2?1:2},100,300,500)`)));
  assert.equal(acrossGroups.filter(value=>value==="reserved").length,3);
  assert.equal(acrossGroups.filter(value=>value==="budget_limit").length,5);
  assert.equal(await sql("select sum(charged_micros) from public.bracket_assistant_usage"),"300");
  await sql("truncate public.bracket_assistant_usage");
  const oneUser = await Promise.all(Array.from({length:6},(_,i)=>sql(`select fixture_reserve(${200+i},100,${i%2?1:3},100,300,500)`)));
  assert.equal(oneUser.filter(value=>value==="reserved").length,1);
  assert.equal(oneUser.filter(value=>value==="busy").length,5);
  await sql("truncate public.bracket_assistant_usage");
  const monthly = await Promise.all(Array.from({length:8},(_,i)=>sql(`select fixture_reserve(${300+i},${300+i},${i%2?1:3},100,300,500)`)));
  assert.equal(monthly.filter(value=>value==="reserved").length,5);
  assert.equal(monthly.filter(value=>value==="budget_limit").length,3);
  assert.equal(await sql("select sum(charged_micros) from public.bracket_assistant_usage"),"500");
  console.log("Three concurrent reservation tests passed: shared tournament cap, one user in flight, global monthly cap.");
}
main().catch(error=>{console.error(error.message); process.exitCode=1;});
