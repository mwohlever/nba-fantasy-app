/* eslint-disable @typescript-eslint/no-require-imports */
const test=require('node:test'),assert=require('node:assert/strict');
const {host,nodes,context}=require('./helpers/scores-harness.cjs');
context.capturePull=true;require('react').useId=()=> 'nba-defaults-test';
const Builder=require('../components/lineups/LineupBuilder.tsx').default,Pool=require('../components/lineups/PlayerPool.tsx').default,Slot=require('../components/lineups/SlotDraftModal.tsx').default;
const {useDraftBrowserState}=require('../lib/lineups/useDraftBrowserState.ts');
const {matchesDraftSlate}=require('../lib/lineups/draftBrowser.ts');
const find=(tree,type)=>nodes(tree).find(n=>n.type===type),tick=()=>new Promise(r=>setImmediate(r));
const oldFetch=global.fetch;
test.after(()=>{global.fetch=oldFetch;});
global.window={innerWidth:390,setTimeout,clearTimeout,addEventListener(){},removeEventListener(){}};
global.document={addEventListener(){},removeEventListener(){},visibilityState:'visible'};
const players=[{id:1,name:'Zulu guard',position_group:'G',is_active:true},{id:2,name:'Off-slate guard',position_group:'G',is_active:true},{id:3,name:'Unknown forward',position_group:'F/C',is_active:true}];
async function setup({delay=false,fail=false}={}) {
 Object.assign(context,{pathname:'/lineups/draft',sport:'nba',group:'a',team:1,loading:false,switching:false});
 const props={sport:'nba',players,teams:[{id:1,name:'First'}],slates:[1,2].map(id=>({id,sport:'nba',date:'2025-12-01',is_locked:id===2})),slateTeamConfigs:[{slate_id:1,team_id:1,draft_order:1,is_participating:true},{slate_id:2,team_id:1,draft_order:1,is_participating:true}],playerAverages:[],initialSelectedSlateId:1,savedLineupsForInitialSlate:[],playerStats:[],teamResults:[],defaultViewMode:'draft'};
 let release=()=>{};const calls=[];
 global.fetch=async url=>{calls.push(url);const id=Number(new URL(url,'http://fixture').searchParams.get('slateId')??1),scope={groupId:'a',sport:'nba',slateId:id};if(url==='/api/me')return{ok:true,json:async()=>({user:{role:'player'},groupContext:{team:{id:1,name:'First'}}})};
 if(url.startsWith('/api/slate-availability')){if(delay)await new Promise(r=>{release=r;});if(fail)return{ok:false,json:async()=>({error:'Unavailable'})};return{ok:true,json:async()=>({...scope,availablePlayerIds:id===1?[1,3]:[2]})};}
 return{ok:true,json:async()=>url.startsWith('/api/lineups?')?{...scope,lineups:[],draftContext:{...scope,participants:props.teams,canProxyDraft:false,slate:props.slates.find(s=>s.id===id)}}:url.startsWith('/api/player-stats')?{...scope,playerStats:[]}:url.startsWith('/api/team-results')?{...scope,teamResults:[]}:{}};};
 const h=host(Builder);h.render(props,true);await tick();if(!delay){h.render(props,true);await tick();}
 const render=()=>h.render(props),pool=()=>find(render(),Pool).props;
 return{h,props,render,pool,calls,release:()=>release()};
}
test('NBA main browser blocks unknown slate, then filters exact selected frozen membership without resetting All Players',async()=>{
 const s=await setup({delay:true});assert.equal(s.pool().onSlateOnly,true);assert.deepEqual(s.pool().filteredPlayers,[]);assert.equal(s.pool().slateAvailabilityReady,false);
 s.pool().setOnSlateOnly(false);assert.deepEqual(s.pool().filteredPlayers.map(p=>p.id),[1,2,3]);s.release();await tick();await tick();assert.equal(s.pool().onSlateOnly,false);s.pool().setOnSlateOnly(true);assert.deepEqual(s.pool().filteredPlayers.map(p=>p.id),[1,3]);
 s.pool().setPositionFilter('F/C');assert.deepEqual(s.pool().filteredPlayers.map(p=>p.id),[3]);s.pool().setSearchTerm('unknown');assert.deepEqual(s.pool().filteredPlayers.map(p=>p.id),[3]);assert(s.calls.some(u=>u.includes('/api/slate-availability?slateId=1&sport=nba')));s.h.unmount();
});
test('NBA unavailable slate stays filtered and explicitly disclosed; broader browsing remains an explicit choice',async()=>{
 const s=await setup({fail:true});assert.equal(s.pool().onSlateOnly,true);assert.deepEqual(s.pool().filteredPlayers,[]);assert.match(s.pool().slateAvailabilityError,/Could not refresh/);s.pool().setOnSlateOnly(false);assert.equal(s.pool().filteredPlayers.length,3);s.h.unmount();
});
test('draft changes clear stale membership immediately and initialize the next draft with its own pool',async()=>{
 const s=await setup();s.pool().setOnSlateOnly(false);s.pool().setSearchTerm('Zulu');s.props.initialSelectedSlateId=2;let tree=s.h.remount(s.props,true);assert.equal(find(tree,Pool).props.onSlateOnly,true);assert.deepEqual(find(tree,Pool).props.filteredPlayers,[]);assert.equal(find(tree,Pool).props.searchTerm,'');await tick();s.h.render(s.props,true);await tick();assert.deepEqual(s.pool().filteredPlayers.map(p=>p.id),[2]);s.h.unmount();
});
test('NBA main and slot receive one professional season selection and preserve it through refresh loading',async()=>{
 const s=await setup();const modal=()=>find(s.render(),Slot).props;s.pool().onCenterSeasonChange(2026);assert.equal(s.pool().centerSeason,2026);assert.equal(modal().centerSeason,2026);modal().onCenterSeasonChange(2025);assert.equal(s.pool().centerSeason,2025);assert.equal(modal().centerSeason,2025);s.h.unmount();
});
test('scoped browser choices survive loading/renders, reject stale-scope effects, reset on new mounts and isolate sports/groups/drafts',()=>{
 const h=host(({scope})=>useDraftBrowserState(scope,true));let [value,set]=h.render({scope:'a:nba:1'});assert(value);set(false);assert.equal(h.render({scope:'a:nba:1'})[0],false);
 const stale=set;assert.equal(h.render({scope:'a:nba:2'})[0],true);h.render({scope:'a:nba:2'})[1](false);stale(true);assert.equal(h.render({scope:'a:nba:2'})[0],false);assert.equal(h.render({scope:'b:nba:2'})[0],true);assert.equal(h.render({scope:'a:nfl:2'})[0],true);assert.equal(h.remount({scope:'a:nba:1'},false)[0],true);h.unmount();
});
test('professional slate membership never treats unknown state as All Players',()=>{
 const ids=new Set([1]);assert(!matchesDraftSlate(true,false,ids,1));assert(matchesDraftSlate(true,true,ids,1));assert(!matchesDraftSlate(true,true,ids,2));assert(matchesDraftSlate(false,false,ids,2));
});
test('NBA picker excludes off-slate, owned and wrong-position players; profile returns preserve choices',async()=>{
 Object.assign(context,{group:'a'});const selected=[],h=host(Slot),props={sport:'nba',slateId:1,targetDraftSlot:{teamId:1,teamName:'First',positionGroup:'G',slotIndex:1},setTargetDraftSlot:s=>selected.push(s),players,playerAverageMap:new Map(),playerProjections:{},availablePlayerIdsForSlate:[1,3],availablePlayerIdSet:new Set([1,3]),isAvailabilityLoading:false,slateAvailabilityReady:true,getOwnerTeamForPlayer:()=>null,setDraftingPlayer(){},handleAssignPlayerToTeam:async()=>true,selectedSeason:'2026',centerSeason:2027,rosterSlots:[{position:'G',slot_count:2},{position:'F/C',slot_count:3}],isAssigningPlayer:false};const pool=()=>find(h.render(props),Pool).props;
 assert.equal(pool().onSlateOnly,true);assert.equal(pool().positionFilter,'G');assert.deepEqual(pool().filteredPlayers.map(p=>p.id),[1]);pool().setOnSlateOnly(false);pool().setSearchTerm('off');props.hidden=true;assert.deepEqual(pool().filteredPlayers.map(p=>p.id),[2]);props.hidden=false;assert.equal(pool().searchTerm,'off');assert.equal(pool().onSlateOnly,false);props.slateId=2;assert.equal(pool().onSlateOnly,true);assert.equal(pool().searchTerm,'');props.slateAvailabilityReady=false;assert.deepEqual(pool().filteredPlayers,[]);h.unmount();assert.deepEqual(selected,[]);
});
