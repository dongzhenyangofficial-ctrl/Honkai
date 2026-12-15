const assert=require('node:assert/strict');
const {tick,newContext,recognize}=require('../src/relic-workflow.cjs');
const {contracts,recover}=require('../src/relic-recovery.cjs');
const stream=require('../src/stream-recovery.cjs');
const clone=x=>structuredClone(x);
const corrupt=require('./fixtures/recovery-20261010/corrupt-stream.json').observation;
const battle=require('./fixtures/recovery-20261010/battle-speed-unknown.json').observation;
(async()=>{
  const now=Date.now();
  let c={...newContext(battle.epoch)},o=clone(battle),actions=[];
  const io={observe:async()=>clone(o),handle:async(_,input)=>actions.push(input),agent:{decide:async()=>{throw Error('Unexpected agent escalation');}}};
  const storage={load:async()=>clone(c),save:async v=>{c=clone(v);}};
  await tick({},io,storage);assert.equal(actions.length,1);assert.equal(actions[0].requireAutoOff,true);
  assert.equal(c.speedConfirmed,false);assert.equal(c.agentCalls,0);
  o.relicVision.auto='on';await tick({},io,storage);await tick({},io,storage);
  assert.equal(c.status,'auto_ready');assert.equal(c.autoConfirmed,true);assert.equal(c.speedConfirmed,false);
  assert.deepEqual(c.completedBattles,[]);assert.equal(c.consumed,null);
  assert.ok(contracts(battle,recognize(battle),c).enable_auto);
  // The failed run also left an unverified speed click pending. It must yield
  // to automatic battle without waiting 90 seconds or toggling speed again.
  for(const pendingAction of ['enable_speed','disable_auto']){
    c={...newContext(battle.epoch),pending:{action:pendingAction,screen:'battle',at:now-6000}};o=clone(battle);actions=[];
    await tick({},io,storage);assert.equal(actions.length,1);assert.equal(actions[0].requireAutoOff,true);
    o.relicVision.auto='on';o.relicVision.speed='off';await tick({},io,storage);await tick({},io,storage);
    assert.equal(actions.length,1);assert.equal(c.status,'auto_ready');assert.equal(c.speedConfirmed,false);
    c.speedRetryAfter=Date.now()-1;
    await tick({},io,storage);assert.equal(actions.length,2);assert.equal(actions[1].intent,'disable_auto');
  }

  c={...newContext(corrupt.epoch),unknownSince:now-40000};o=clone(corrupt);actions=[];
  assert.equal(stream.eligible(o,c),true);
  for(const patch of [{unknownSince:now},{streamReconnects:1},{pending:{action:'开始挑战'}},{pending:{action:'submit_code'}}])assert.equal(stream.eligible(o,{...c,...patch}),false);
  for(const patch of [{simulation:true},{viewportStable:false},{screens:[{name:'loading'}]},{videoMetrics:{available:false}},{targets:[{label:'进入游戏',source:'dom'}]}])assert.equal(stream.eligible({...o,...patch},c),false);
  io.agent={decide:async r=>{assert.deepEqual(r.allowedActions,['reconnect_stream']);return {observationId:r.observation.id,action:'reconnect_stream',expected:'loading',reason:'Recorded frame has severe horizontal corruption'};}};
  await tick({},io,storage);
  assert.equal(actions[0].action,'reconnect_stream');assert.ok(actions[0].unknownSince<=now-40000);
  assert.equal(c.streamReconnects,1);assert.equal(c.pending,null);assert.equal(c.detailProof,null);
  assert.ok(c.history.some(h=>h.type==='stream_reconnected'&&h.verified===false));
  assert.notEqual(c.status,'completed');
  // Cloud home is handled through normal login actions, not by replaying start.
  o={...o,screens:[{name:'authenticated'}],targets:[{label:'进入游戏',source:'dom'}]};
  await tick({},io,storage);assert.equal(actions.at(-1).action,'login_action');

  // Corrupted OCR may drift while the model decides; a recovered menu must win.
  for(const recovered of [false,true]){
    const state={...newContext(corrupt.epoch),unknownSince:now-40000};let inputs=0;
    const fresh={...clone(corrupt),targets:[...corrupt.targets,{label:'new OCR fragment',x:100,y:100}],...(recovered?{screens:[{name:'world'}]}:{})};
    await recover({adapter:{},io:{observe:async()=>fresh},c:state,o:corrupt,f:recognize(corrupt),persist:async()=>{},issue:async()=>{inputs++;},reason:'UNRECOGNIZED_SCREEN',directory:'.',agent:io.agent});
    assert.equal(inputs,recovered?0:1);
  }

  const lifecycle=require('../src/runner-lifecycle.cjs'),allowed=lifecycle.allowed;
  lifecycle.allowed=async()=>{};
  try{
    for(const mode of ['ok','stale','recovered','wrong-page','budget','deadline']){
      let reloads=0;
      const adapter={latest:clone(corrupt),streamReconnects:mode==='budget'?1:0,nextTaskObservation:clone(corrupt),page:{url:()=>mode==='wrong-page'?'https://example.com/cloud':'https://sr.mihoyo.com/cloud/',reload:async()=>{reloads++;}}};
      const input={observationId:mode==='stale'?'old':corrupt.id,unknownSince:now-40000,deadline:mode==='deadline'?now-1:now+60000};
      const observe=async()=>mode==='recovered'?{...clone(corrupt),screens:[{name:'world'}]}:clone(corrupt);
      if(mode==='ok'){
        assert.deepEqual(await stream.reconnect(adapter,input,observe),{reloaded:true,verified:false});
        assert.equal(reloads,1);assert.equal(adapter.latest,null);assert.equal(adapter.nextTaskObservation,undefined);
      }else {await assert.rejects(()=>stream.reconnect(adapter,input,observe));assert.equal(reloads,0);}
    }
  }finally{lifecycle.allowed=allowed;}
  console.log('PASS recorded incidents: ambiguous speed restores auto; bounded stream reconnect, OCR drift/recovered-frame guards, same-page executor and no invented completion');
})().catch(error=>{console.error(error);process.exitCode=1;});
