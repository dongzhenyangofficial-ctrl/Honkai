const fs=require('node:fs/promises'),path=require('node:path'),{promisify}=require('node:util'),{execFile}=require('node:child_process');
const {dateKey:today}=require('../src/daily-state.cjs'),lifecycle=require('../src/runner-lifecycle.cjs'),timing=require('../src/daily-timing.cjs');
(async()=>{
 const root=require('../src/data-root.cjs'),dir=path.join(root,'artifacts/daily'),lock=path.join(root,'artifacts/relic/runner.lock');
 const day=process.env.HONKAI_RUN_DAY||today(),file=path.join(dir,day+'.json'),timingFile=path.join(dir,'timing-'+day+'.json');
 await fs.mkdir(dir,{recursive:true});await fs.mkdir(path.dirname(lock),{recursive:true});
 try{await fs.writeFile(lock,String(process.pid),{flag:'wx'});}catch(e){throw Error('BROWSER_TASK_LOCKED');}
 process.env.HONKAI_RUN_DAY=day;
 let id=process.env.HONKAI_ATTEMPT_ID;
 let sessionStarted=false;
 try{
  const load=async()=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
  const existing=await load();
  if(process.env.HONKAI_REPEAT_RELIC!=='1'&&['completed','partial'].includes(existing?.status)){if(id)await timing.finish(timingFile,id,existing.status);return;}
  id||=await timing.begin(timingFile,day,'cli');await lifecycle.begin();
  const checkDay=()=>{if(today()!==day)throw Error('GAME_DAY_CHANGED');};checkDay();
  await promisify(execFile)(process.execPath,[path.join(__dirname,'workflow-cli.cjs'),'start'],{windowsHide:true});
  sessionStarted=true;
  const connection=JSON.parse(await fs.readFile(path.join(root,'artifacts/host/connection.json'),'utf8'));
  const req=async body=>{try{const r=await fetch('http://127.0.0.1:'+connection.port+'/task',{method:'POST',headers:{Authorization:'Bearer '+connection.token,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(240000)});if(!r.ok)throw Error(await r.text());return await r.json();}finally{await timing.touch(timingFile,id);}};
  const result=await require('../src/daily-run.cjs').run({req,day,checkDay,repeatRelic:process.env.HONKAI_REPEAT_RELIC==='1',settings:{dungeon:process.env.RELIC_DUNGEON,runs:Number(process.env.RELIC_RUNS)||0},
   load,
   save:async state=>{await fs.writeFile(file+'.tmp',JSON.stringify(state,null,2));await fs.rename(file+'.tmp',file);},
   stage:name=>timing.stage(timingFile,id,name),emit:event=>console.log(JSON.stringify(event))});
  await timing.finish(timingFile,id,result.status);
 }catch(e){
  try{
  await lifecycle.fail('daily',e);
  const clock=await timing.read(path.join(dir,'session.json')).catch(()=>null);
  await timing.finish(timingFile,id,clock?.status==='timed_out'?'timed_out':'failed');
  }finally{
  if(sessionStarted)await promisify(execFile)(process.execPath,[path.join(__dirname,'workflow-cli.cjs'),'close'],{windowsHide:true}).catch(async closeError=>{
   await fs.writeFile(path.join(dir,'cleanup-error.json'),JSON.stringify({at:new Date().toISOString(),error:closeError.message})).catch(()=>{});
  });
  }
  throw e;
 }finally{await fs.unlink(lock).catch(()=>{});}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
