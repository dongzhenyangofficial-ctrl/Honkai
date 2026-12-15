const fs=require('node:fs/promises'),path=require('node:path');
const {write:atomicWrite}=require('./atomic-json.cjs');
let enabled=false,startedAt=null,timer=null;
const file=process.env.DAILY_CLOCK_FILE||path.join(require('./data-root.cjs'),'artifacts/daily/session.json');
const write=data=>atomicWrite(file,data);
const exitCloud=adapter=>require('./cloud-session-exit.cjs').exit(adapter,{directory:path.dirname(file)});
function check(adapter){
 if(adapter.dailyDeadline&&Date.now()>=adapter.dailyDeadline)throw Error('DAILY_20_MINUTE_TIMEOUT');
}
async function begin(adapter){
 await write({status:'waiting_for_world',startedAt:null});
 clearTimeout(timer);timer=null;enabled=true;startedAt=null;delete adapter.dailyDeadline;
}
async function arm(adapter,start,deadline,{exit=exitCloud}={}){
 await write({status:'running',startedAt:start,deadline});
 clearTimeout(timer);
 startedAt=start;adapter.dailyDeadline=deadline;
 timer=setTimeout(()=>adapter.queueDailyTimeout(async()=>{
  if(adapter.dailyDeadline!==deadline)return;
  enabled=false;
  const record={status:'timed_out',startedAt:start,deadline,endedAt:Date.now(),error:'DAILY_20_MINUTE_TIMEOUT'};
  try{
   const proof=await exit(adapter);
   if(proof?.verified!==true)throw Error('CLOUD_EXIT_NOT_VERIFIED');
   record.exit=proof;
  }catch(e){record.exitError=e.message;}
  // The caller can still obtain exit evidence and close the host through its normal cleanup.
  await write(record);
 }).catch(e=>console.error('DAILY_TIMEOUT_CLEANUP_FAILED:',e.message)),Math.max(0,deadline-Date.now()));
}
async function observe(adapter,o){
 if(!enabled||startedAt||o.screens?.[0]?.name!=='world')return;
 const start=Date.now();await arm(adapter,start,start+20*60e3);
}
async function finish(adapter,{exitCloud:exit=exitCloud}={}){
 const proof=await exit(adapter);if(proof?.verified!==true)throw Error('CLOUD_EXIT_NOT_VERIFIED');
 enabled=false;clearTimeout(timer);delete adapter.dailyDeadline;
 let persisted={};try{persisted=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 await write({status:'completed',startedAt:startedAt??persisted.startedAt??null,endedAt:Date.now(),exit:proof});
 setTimeout(()=>adapter.page.context().close().catch(()=>{}),100);return {closing:true,exit:proof};
}
module.exports={begin,observe,arm,check,finish};
