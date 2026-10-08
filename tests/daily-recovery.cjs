const assert=require('node:assert/strict');
const {run}=require('../src/daily-recovery.cjs');
const copy=x=>structuredClone(x);
function fixture(stage){
 let state=null,calls=0,executed=0,resumed=null;
 let o={id:'one',epoch:'test',screens:[{name:'notice'}],targets:[{label:'我知道了',source:'dom'}],size:{width:1440,height:810},screenshot:'fixture.png'};
 const storage={load:async()=>copy(state),save:async c=>{state=copy(c);},resume:async c=>{resumed=copy(c);}};
 const io={observe:async()=>copy(o),handle:async()=>{executed++;o={...o,id:'two',screens:[{name:'world'}],targets:[]};}};
 const agent={decide:async request=>{calls++;assert.equal(request.context.stage,stage);assert.ok(request.allowedActions.includes('dismiss_notice'));return {observationId:request.observation.id,action:'dismiss_notice',expected:'world',reason:'visible notice'};}};
 return {args:{stage,adapter:{epoch:'test'},storage,io,agent},get state(){return state;},get calls(){return calls;},get executed(){return executed;},get resumed(){return resumed;}};
}
(async()=>{
 for(const stage of ['login','commission','relic','activity']){
  const f=fixture(stage);const execute=async()=>{throw Error('locator.click: Timeout 1500ms exceeded');};
  await run({...f.args,execute});assert.equal(f.calls,0);
  await run({...f.args,execute});assert.equal(f.calls,1);assert.equal(f.executed,1);
  const normal=stage==='login'?{ready:true}:{context:{status:'completed'}};
  assert.deepEqual(await run({...f.args,execute:async()=>normal}),normal);assert.equal(f.calls,1);
 }
 for(const stage of ['commission','relic','activity']){
  const f=fixture(stage),task={runId:'task',status:'needs_attention',error:'UNKNOWN_SCREEN',claimVerified:false,rewardConfirmed:false,pending:{action:'old'}};
  await run({...f.args,execute:async()=>({context:copy(task)})});
  assert.equal(f.calls,1);assert.equal(f.resumed.status,'running');assert.equal(f.resumed.claimVerified,false);assert.equal(f.resumed.rewardConfirmed,false);
 }
 for(const error of ['RECOVERY_BUDGET_EXHAUSTED','RECOVERY_AGENT_STOPPED']){
  const f=fixture('relic'),result={context:{status:'needs_attention',error}};
  assert.deepEqual(await run({...f.args,execute:async()=>result}),result);assert.equal(f.calls,0);
 }
 const stale=fixture('login');stale.args.agent.decide=async r=>({observationId:'obsolete',action:'dismiss_notice',expected:'world',reason:'bad'});
 for(let i=0;i<2;i++)await run({...stale.args,execute:async()=>{throw Error('click failed');}});
 assert.equal(stale.executed,0);assert.equal(stale.state.error,'STALE_AGENT_RESPONSE');
 const stop=fixture('activity');stop.args.agent.decide=async r=>({observationId:r.observation.id,action:'stop',expected:'none',reason:'cannot recover'});
 await assert.rejects(run({...stop.args,execute:async()=>({context:{status:'needs_attention'}})}),/RECOVERY_STOPPED/);
 let attempted=false;
 await assert.rejects(run({...stop.args,execute:async()=>{attempted=true;}}),/RECOVERY_STOPPED/);assert.equal(attempted,false);
 for(const reason of ['CONTROL_STOPPED','TOTAL_RUN_TIMEOUT','Target page, context or browser has been closed']){
  const f=fixture('login');await assert.rejects(run({...f.args,execute:async()=>{throw Error(reason);}}));assert.equal(f.calls,0);
 }
 const world={id:'world',epoch:'test',screens:[{name:'world'}],targets:[],size:{width:1440,height:810}};
 const menu=fixture('commission');menu.args.io.observe=async()=>copy(world);
 menu.args.agent.decide=async r=>{assert.ok(r.allowedActions.includes('open_phone'));return {observationId:'world',action:'open_phone',expected:'phone_menu'};};
 await run({...menu.args,execute:async()=>({context:{status:'needs_attention',error:'MENU_TRANSITION_NOT_CONFIRMED'}})});assert.equal(menu.executed,1);
 const empty=fixture('commission');empty.args.io.observe=async()=>({...world,screens:[]});
 await assert.rejects(run({...empty.args,execute:async()=>({context:{status:'needs_attention',error:'UNKNOWN'}})}),/RECOVERY_NO_SAFE_ACTION/);assert.equal(empty.calls,0);
 console.log('PASS daily recovery: four stages, resume loop, no invented completion, stale decision, stop latch, terminal exclusions');
})().catch(e=>{console.error(e);process.exitCode=1;});
