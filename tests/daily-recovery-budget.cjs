const assert=require('node:assert/strict');
const {run}=require('../src/daily-recovery.cjs');
const copy=x=>structuredClone(x),realNow=Date.now;let time=100000;Date.now=()=>time;
function fixture(mode){
 let state=null,calls=0,inputs=0,sequence=0;
 const observation=()=>({id:String(++sequence),epoch:'test',size:{width:1440,height:810},screens:[],targets:['委托','委托奖励','变更委托',`当前持有：${sequence}`].map(label=>({label,x:20+sequence,y:20}))});
 const args={stage:'commission',adapter:{epoch:'test'},now:()=>time,
  execute:async()=>({context:{status:'needs_attention',error:'CLAIM_SUCCESS_NOT_CONFIRMED'}}),
  storage:{load:async()=>copy(state),save:async c=>{state=copy(c);},resume:async()=>{}},
  io:{observe:async()=>{const o=observation();if(mode==='overlay'&&sequence%2===0){o.screens=[{name:'notice'}];o.targets.push({label:'我知道了',source:'dom'});}return o;},handle:async()=>{inputs++;}},
  agent:{decide:async r=>{calls++;return {observationId:r.observation.id,action:'close_commission',expected:'phone_menu',reason:'visible commission'};}}};
 return {args,get state(){return state;},get calls(){return calls;},get inputs(){return inputs;}};
}
(async()=>{
 const drift=fixture('drift');await run(drift.args);assert.equal(drift.inputs,1);
 // New OCR signatures must not replenish the three-attempt budget.
 for(let i=0;i<2;i++){time+=31000;await run(drift.args);}
 time+=31000;await assert.rejects(run(drift.args),/RECOVERY_BUDGET_EXHAUSTED/);assert.equal(drift.calls,3);
 const overlay=fixture('overlay');await run(overlay.args);assert.equal(overlay.inputs,0);assert.ok(overlay.state.history.some(h=>h.type==='agent_stale_discarded'));
 const timeout=fixture('drift');await run(timeout.args);time+=180001;await assert.rejects(run(timeout.args),/RECOVERY_BUDGET_EXHAUSTED/);assert.equal(timeout.calls,1);
 console.log('PASS daily recovery: OCR drift allowed for navigation, overlay rejected, attempts and elapsed time bounded');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{Date.now=realNow;});
