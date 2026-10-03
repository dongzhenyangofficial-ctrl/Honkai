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
 c.pending=null;speed='unknown';const count=actions.length;await step();assert.equal(actions.length,count);assert.equal(c.autoConfirmed,false);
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
  io.observe=observeBattle;speed='unknown';await step();assert.equal(c.status,'running');assert.equal(agentCalls,1);
 }
 console.log('PASS battle speed: speed before auto, delayed click confirmation, no toggle when on, manual off, unknown waits');
})().catch(e=>{console.error(e);process.exitCode=1;});
