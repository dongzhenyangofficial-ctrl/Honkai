const assert=require('node:assert/strict');
let {run}=require('../src/daily-recovery.cjs');
if(process.argv.includes('--baseline')){
 const path=require('node:path'),vm=require('node:vm');
 const source=require('node:child_process').execFileSync('git',['show','HEAD:src/daily-recovery.cjs'],{encoding:'utf8'});
 const context={module:{exports:{}},require:require('node:module').createRequire(path.resolve('src/daily-recovery.cjs')),__dirname:path.resolve('src')};
 vm.runInNewContext(source,context);run=context.module.exports.run;
}
const {tick,create}=require('../src/commission-workflow.cjs');
const copy=x=>structuredClone(x);
(async()=>{
 let recovery=null,calls=0,inputs=0;
 let task={...create(),claimSubmitted:true,claimVerified:true,exiting:true};
 let o={id:'one',epoch:'test',size:{width:1440,height:810},screens:[{name:'unknown'}],targets:[]};
 const storage={load:async()=>copy(recovery),save:async c=>{recovery=copy(c);}};
 const args={stage:'commission',adapter:{epoch:'test'},storage,io:{observe:async()=>copy(o)},agent:{decide:async r=>{calls++;return {observationId:r.observation.id,action:'stop',expected:'none'};}}};
 const race=async()=>{throw Error('ACTION_PRECONDITION_CHANGED');};
 await run({...args,execute:race});
 // Successful intervening steps mean the next race is not a consecutive failure.
 await run({...args,execute:async()=>({context:{...task,phase:'commission',status:'running'}})});
 o={...o,id:'two',screens:[{name:'world'}]};
 await run({...args,execute:race});
 assert.equal(calls,0);
 // The authoritative task observes world and completes without another input.
 const result=await run({...args,execute:()=>tick({}, {observe:async()=>copy(o),handle:async()=>{inputs++;}}, {load:async()=>copy(task),save:async c=>{task=copy(c);}})});
 assert.equal(result.context.status,'completed');assert.equal(inputs,0);assert.equal(calls,0);
 // Replay the saved real task and final world observation without touching live state.
 const fs=require('node:fs'),file='.dev-data/engine/artifacts/recovery/commission.json';
 if(fs.existsSync(file)){
  const saved=JSON.parse(fs.readFileSync(file));
  if(saved.taskContext?.claimVerified&&saved.taskContext.exiting&&fs.existsSync(saved.lastObservation?.replace(/\.png$/,'.json')||'')){
   task=copy(saved.taskContext);task.status='running';delete task.runtime;
   o=JSON.parse(fs.readFileSync(saved.lastObservation.replace(/\.png$/,'.json')));
   const replay=await tick({}, {observe:async()=>copy(o),handle:async()=>{throw Error('Unexpected input after successful exit');}}, {load:async()=>copy(task),save:async c=>{task=copy(c);}});
   assert.equal(replay.context.status,'completed');console.log('PASS saved incident replay: claimed rewards and world screenshot complete without input');
  }
 }
 console.log('PASS recovery transition: separated precondition races do not invoke agent; verified commission completes on world');
})().catch(e=>{console.error(e);process.exitCode=1;});
