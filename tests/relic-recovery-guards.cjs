const assert=require('node:assert/strict');
const {recover}=require('../src/relic-recovery.cjs');
const {newContext}=require('../src/relic-workflow.cjs');
(async()=>{
 const o={id:'a',epoch:'test',size:{width:1440,height:709},targets:[]},f={screen:'world',labels:[]};
 for(const mode of ['invalid','stale-response','stale-screen','budget']){
  const c=newContext('test');let calls=0,inputs=0;
  if(mode==='budget')c.recoveryAttempts=3;
  await recover({adapter:{},io:{observe:async()=>({...o,epoch:'changed'})},c,o,f,persist:async()=>{},issue:async()=>{inputs++;},reason:'test',directory:'.',agent:{decide:async()=>{calls++;return {action:mode==='invalid'?'start_battle':'open_guide',expected:'guide',observationId:mode==='stale-response'?'old':'a',reason:'test'};}}});
  assert.equal(inputs,0);
  if(mode==='budget'){assert.equal(calls,0);assert.equal(c.status,'needs_attention');}
  else if(mode==='stale-screen')assert.ok(c.history.some(h=>h.type==='agent_stale_discarded'));
  else assert.equal(c.status,'waiting_for_recovery');
 }
 console.log('PASS recovery guards: invalid action, stale response, changed screen, bounded attempts');
})().catch(e=>{console.error(e);process.exitCode=1;});
