const assert=require('node:assert/strict'),{tick,newContext}=require('../src/relic-workflow.cjs');
(async()=>{
 let c=newContext('test'),speed='off',auto='on',seq=0;const actions=[];
 const io={observe:async()=>({id:String(seq++),epoch:'test',size:{width:1440,height:810},screens:[],targets:[{label:'1/2',x:70,y:30}],relicVision:{speed,auto,speedTarget:{x:1245,y:36},autoTarget:{x:1321,y:36}}}),handle:async(a,cmd)=>actions.push(cmd)};
 const storage={load:async()=>structuredClone(c),save:async v=>{c=structuredClone(v);}};
 const step=()=>tick({epoch:'test'},io,storage);
 await step();assert.equal(actions[0].intent,'disable_auto');assert.equal(c.autoConfirmed,false);
 await step();assert.equal(actions.length,1);
 auto='off';await step();assert.equal(actions[1].intent,'enable_speed');await step();assert.equal(actions.length,2);
 speed='on';await step();assert.equal(actions[2].requireAutoOff,true);
 auto='on';await step();await step();assert.equal(c.status,'auto_ready');assert.equal(c.speedConfirmed,true);
 speed='off';await step();assert.equal(actions.at(-1).intent,'disable_auto');assert.equal(c.autoConfirmed,false);
 c.pending=null;speed='unknown';const count=actions.length;await step();assert.equal(actions.length,count);assert.equal(c.autoConfirmed,true);assert.equal(c.speedConfirmed,false);
 auto='unknown';await step();assert.equal(c.autoConfirmed,false);
 // A continuous recognition failure enters recovery and the next tick still runs.
 let agentCalls=0;
 io.agent={decide:async r=>{agentCalls++;assert.equal(r.reason,'SPEED_STATE_UNRECOGNIZED');return {observationId:r.observation.id,action:'wait',expected:'none',reason:'wait for clear frame'};}};
 c.speedUnknownSince=Date.now()-31000;await step();assert.equal(c.status,'waiting_for_recovery');assert.equal(agentCalls,1);assert.equal(actions.length,count);
 await step();assert.equal(c.status,'waiting_for_recovery');assert.equal(agentCalls,1);
 speed='on';auto='on';await step();await step();assert.equal(c.status,'auto_ready');assert.equal(c.speedUnknownSince,undefined);
 // Leaving battle must discard the timer even when the next frame is unusable.
 const observeBattle=io.observe;
 for(const screen of ['battle_pause','team','loading','unknown']){
  c.speedUnknownSince=Date.now()-120000;c.pending=null;
  io.observe=async()=>({...await observeBattle(),screens:[{name:screen}],targets:[],quality:{usable:false}});
  await step();assert.equal(c.speedUnknownSince,undefined);assert.equal(c.speedConfirmed,false);
  io.observe=observeBattle;speed='unknown';auto='unknown';await step();assert.equal(c.status,'running');assert.equal(agentCalls,1);
 }
 // Replay the failed 6/10 battle: ambiguous speed must not block confirmed OFF.
 c.pending=null;auto='off';speed='unknown';await step();assert.equal(actions.at(-1).requireAutoOff,true);
 const resumed=actions.length;await step();assert.equal(actions.length,resumed);
 auto='on';await step();await step();assert.equal(c.status,'auto_ready');assert.equal(c.speedConfirmed,false);assert.equal(agentCalls,1);
 // A clear OFF frame after ambiguity must resume adjustment, not latch forever.
 c.speedRetryAfter=0;c.speedAdjustmentAttempts=0;c.speedAdjusting=false;
 speed='off';await step();assert.equal(actions.at(-1).intent,'disable_auto');assert.equal(c.autoState,'on');
 auto='off';await step();assert.equal(actions.at(-1).intent,'enable_speed');assert.equal(c.autoState,'off');
 speed='on';await step();assert.equal(actions.at(-1).requireAutoOff,true);
 auto='on';await step();assert.equal(c.autoState,'on');
 // Ambiguous quality and non-battle frames never retain the previous ON/OFF log.
 for(const patch of [{quality:{usable:false}},{targets:[],screens:[{name:'loading'}]}]){
  io.observe=async()=>({...await observeBattle(),...patch});await step();assert.equal(c.autoState,'unknown');
 }
 io.observe=observeBattle;c.pending=null;speed='off';auto='on';
 c.speedAdjustmentAttempts=3;c.speedAdjusting=false;
 const bounded=actions.length;await step();assert.equal(actions.length,bounded);
 auto='off';await step();assert.equal(actions.at(-1).requireAutoOff,true,'exhausted speed budget still restores automatic battle');
 // Repeated uncertain adjustments cool down and stop after three rounds.
 c=newContext('test');auto='on';speed='off';
 for(let attempt=1;attempt<=3;attempt++){
  await step();assert.equal(actions.at(-1).intent,'disable_auto');assert.equal(c.speedAdjustmentAttempts,attempt);
  c.pending.at=Date.now()-6000;speed='unknown';auto='off';await step();assert.equal(actions.at(-1).requireAutoOff,true);
  auto='on';speed='off';const cooling=actions.length;await step();assert.equal(actions.length,cooling);
  c.speedRetryAfter=0;
 }
 const exhausted=actions.length;await step();assert.equal(actions.length,exhausted);assert.equal(c.autoState,'on');
 console.log('PASS battle speed: known speed adjustment, ambiguous speed fallback, delayed confirmation, no blind toggles and bounded unknown controls');
})().catch(e=>{console.error(e);process.exitCode=1;});
