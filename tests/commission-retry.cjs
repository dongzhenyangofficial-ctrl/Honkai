const assert=require('node:assert/strict');
const fs=require('node:fs');
const {create,tick}=require('../src/commission-workflow.cjs');
const {run}=require('../src/daily-recovery.cjs');
const originalNow=Date.now;let time=100000;Date.now=()=>time;
const copy=x=>structuredClone(x);
function frame(labels){return {id:String(time),epoch:'test',size:{width:1442,height:822},screens:[],targets:labels.map(label=>({label,x:20,y:20})),screenshot:'fixture.png'};}
const labels=['委托','委托奖励','变更委托','领取奖励','已进行：24/30小时'];
(async()=>{
 let c=create(),o=frame(labels),commands=[];
 const storage={load:async()=>copy(c),save:async x=>{c=copy(x);}};
 const io={observe:async()=>copy(o),handle:async(a,cmd)=>{commands.push(cmd);return {status:'issued'};}};
 const step=async(delta=1000)=>{time+=delta;o.id=String(time);await tick({},io,storage);};
 await step();assert.equal(commands.length,1);assert.equal(c.claimState,'awaiting_confirmation');
 await step();assert.equal(commands.length,1);
 for(let attempt=2;attempt<=3;attempt++){
  await step(31000);assert.equal(commands.length,attempt-1);
  await step();assert.equal(commands.length,attempt);assert.equal(c.claimAttempts,attempt);
 }
 await step(31000);assert.equal(c.error,'CLAIM_RETRY_EXHAUSTED');assert.equal(commands.length,3);
 let agentCalls=0;
 const result=await run({stage:'commission',adapter:{epoch:'test'},storage:{load:async()=>null,save:async()=>{}},execute:async()=>({context:copy(c)}),agent:{decide:async()=>{agentCalls++;}}});
 assert.equal(result.context.error,'CLAIM_RETRY_EXHAUSTED');assert.equal(agentCalls,0);
 // A missed reward popup can be confirmed by an empty commission with a reset timer.
 c=create();commands=[];o=frame(labels);await step();
 o=frame(['委托','委托奖励','变更委托','委托正在进行中，请等待奖励帕！','已进行：0/30小时']);await step();
 assert.equal(c.claimVerified,true);assert.equal(c.exiting,true);assert.equal(commands.filter(x=>x.label==='领取奖励').length,1);
 // A popup confirms success even after the final permitted attempt.
 c=create();commands=[];o=frame(labels);await step();c.claimAttempts=3;o=frame(['获得物品']);await step(31000);assert.equal(c.claimVerified,true);
 // Without positive accumulated-reward evidence, never retry blindly.
 c=create();commands=[];o=frame(labels.filter(x=>!x.startsWith('已进行')));await step();await step(31000);await step();assert.equal(commands.length,1);
 // A network notice between click and confirmation must not permanently suppress retries.
 c=create();commands=[];o=frame(labels);await step();
 o=frame(['我知道了']);o.screens=[{name:'notice'}];await step();
 o=frame(labels);await step(31000);await step();assert.equal(commands.filter(x=>x.label==='领取奖励').length,2);
 // Older persisted contexts have no attempt counter; preserve their submitted click.
 c=create();c.claimSubmitted=true;c.waitSince=time-31000;commands=[];o=frame(labels);await step();await step();
 assert.equal(c.claimAttempts,2);assert.equal(commands.length,1);
 // Replay the incident's saved OCR observation if available; keep private data out of fixtures.
 const incident='.dev-data/engine/artifacts/relic/1791076132594.json';
 if(fs.existsSync(incident)){
  c=create();commands=[];o=JSON.parse(fs.readFileSync(incident));await step();assert.equal(commands[0].loginAction,'dismiss_notice');
  o.screens=[];o.targets=o.targets.filter(t=>t.source!=='dom');o.simulation=true;
  await step();await step(31000);await step();assert.equal(commands.filter(x=>x.label==='领取奖励').length,2);
  console.log('PASS incident OCR replay: notice then bounded claim retry');
 }
 console.log('PASS commission retry: stable evidence, bounded attempts, stop, missed popup, no blind retry');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{Date.now=originalNow;});
