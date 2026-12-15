const assert=require('node:assert/strict');
const {run}=require('../src/daily-run.cjs'),recovery=require('../src/daily-recovery.cjs'),p=require('../app/product.cjs');
(async()=>{
 const activity=require('../src/activity-workflow.cjs');
 let a=activity.create();const navigation=[];
 const activityStorage={load:async()=>structuredClone(a),save:async c=>{a=structuredClone(c);}};
 const frames=[{labels:['队伍','开始挑战','背包内遗器持有数量已达上限，请先清理']},
  {labels:['密伶之径·侵蚀隧洞','挑战']},{labels:[],screen:'world'}];
 for(const f of frames){
  const o={id:'test',epoch:'test',size:{width:1440,height:900},screens:f.screen?[{name:f.screen}]:[],targets:f.labels.map(label=>({label,x:100,y:100})),quality:{usable:true}};
  await activity.tick({}, {observe:async()=>o,handle:async(_,cmd)=>navigation.push(cmd)},activityStorage);
 }
 assert.deepEqual(navigation.map(c=>c.key),['Escape','Escape','F4']);
 assert.deepEqual(navigation[0].requiredLabels,['队伍','开始挑战']);assert.equal(navigation[2].requireScreen,'world');
 const day='2026-10-19',calls=[];
 let state={date:day,commission:{status:'completed',evidence:'previous-claim.png'},relic:{runId:'existing',status:'failed'}};
 const result=await run({day,load:async()=>structuredClone(state),save:async s=>{state=structuredClone(s);},wait:async()=>{},req:async q=>{
  calls.push(q.action);
  if(q.action==='ensure_scene')return {ready:true};
  if(q.action==='initialize')return {runId:'existing',dungeon:'密伶之径'};
  if(q.action==='tick')return {context:{status:'blocked',error:'RELIC_INVENTORY_FULL',blockedEvidence:'full.png',stamina:255}};
  if(q.action==='activity_tick')return {context:{status:'partial',value:200,rewardEvidence:'rewards.png'}};
  return {};
 }});
 assert.equal(result.status,'blocked');assert.equal(result.relic.evidence,'full.png');assert.equal(result.relic.status,'blocked');
 assert.equal(result.activity.value,200);assert.equal(result.commission.evidence,'previous-claim.png');assert.ok(calls.includes('daily_finish'));assert.ok(!calls.includes('commission_tick'));
 const now=new Date('2026-10-19T04:00:00Z'),settings={...p.defaults,enabled:true,time:'07:00'};
 assert.equal(p.due(settings,result,null,now),false);assert.equal(p.nextAt(settings,result,null,now),Date.parse('2026-10-20T07:00:00+08:00'));
 const context={status:'blocked',error:'RELIC_INVENTORY_FULL'};
 const wrapped=await recovery.run({adapter:{epoch:'test'},stage:'relic',execute:async()=>({context}),io:{observe:async()=>{throw Error('must not request recovery');}},storage:{load:async()=>null,save:async()=>{}}});
 assert.equal(wrapped.context,context);
 const exhausted={status:'needs_attention',error:'START_CHALLENGE_NOT_ACCEPTED'};
 assert.equal((await recovery.run({adapter:{epoch:'test'},stage:'relic',execute:async()=>({context:exhausted}),io:{observe:async()=>{throw Error('bounded start must stay stopped');}},storage:{load:async()=>null,save:async()=>{}}})).context,exhausted);
 const saved=structuredClone(state);saved.status='failed';const resumed=[];
 await run({day,load:async()=>saved,save:async()=>{},wait:async()=>{},req:async q=>{resumed.push(q.action);if(q.action==='ensure_scene')return {ready:true};if(q.action==='activity_tick')return {context:{status:'partial',value:200}};return {};}});
 assert.ok(!resumed.includes('initialize'));assert.ok(resumed.includes('daily_finish'));
 console.log('PASS inventory-full daily: preserve commission, no asset cleanup/agent loop, check activity, verified-exit path, blocked outcome, no automatic retry');
})().catch(e=>{console.error(e);process.exitCode=1;});
