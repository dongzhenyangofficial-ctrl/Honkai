const fs=require('node:fs/promises'),path=require('node:path');
const root=require('./data-root.cjs'),stopFile=path.join(root,'artifacts/control-stop.json');
async function begin(){await fs.unlink(stopFile).catch(e=>{if(e.code!=='ENOENT')throw e;});}
async function allowed(){try{await fs.access(stopFile);throw Error('CONTROL_STOPPED');}catch(e){if(e.code!=='ENOENT')throw e;}}
async function fail(task,error){
 const record={task,status:'failed',error:error?.name==='TimeoutError'?'REQUEST_TIMEOUT':String(error.message||error).slice(0,500),at:new Date().toISOString()};
 if(record.error==='fetch failed'){try{await fs.access(path.join(root,'artifacts/host/connection.json'));}catch(e){if(e.code==='ENOENT')record.error='BROWSER_HOST_EXITED';}}
 if(task==='daily'){try{const clock=JSON.parse(await fs.readFile(path.join(root,'artifacts/daily/session.json'),'utf8'));if(clock.status==='timed_out'||clock.deadline&&Date.now()>=clock.deadline){record.status='timed_out';record.error='DAILY_20_MINUTE_TIMEOUT';}}catch{}}
 await fs.mkdir(path.join(root,'artifacts'),{recursive:true});await fs.writeFile(stopFile,JSON.stringify(record,null,2));
 for(const name of task==='daily'?['commission','relic','activity']: [task]){
  const file=path.join(root,'artifacts',name,'context.json');
  try{const c=JSON.parse(await fs.readFile(file,'utf8'));if(!['completed','paused','timed_out','needs_attention'].includes(c.status)){c.status='failed';c.failure=record;for(const p of [file,path.join(root,'artifacts',name,'runs',c.runId,'context.json')]){await fs.writeFile(p+'.tmp',JSON.stringify(c,null,2));await fs.rename(p+'.tmp',p);}}}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 if(task==='daily'){
  const file=path.join(root,'artifacts/daily',(process.env.HONKAI_RUN_DAY||require('./daily-state.cjs').dateKey())+'.json');
  try{const c=JSON.parse(await fs.readFile(file,'utf8'));c.failure=record;c.status=record.status;for(const stage of ['commission','relic','activity'])if(c[stage]&&['running','waiting_for_recovery','auto_ready','waiting_for_evidence','needs_input'].includes(c[stage].status)){c[stage].status=record.status;c[stage].error=record.error;}await fs.writeFile(file+'.tmp',JSON.stringify(c,null,2));await fs.rename(file+'.tmp',file);}catch(e){if(e.code!=='ENOENT')throw e;}
  const clockFile=path.join(root,'artifacts/daily/session.json');
  try{const clock=JSON.parse(await fs.readFile(clockFile,'utf8'));if(['running','waiting_for_world'].includes(clock.status)){Object.assign(clock,{status:record.status,error:record.error,endedAt:Date.now()});await fs.writeFile(clockFile+'.tmp',JSON.stringify(clock,null,2));await fs.rename(clockFile+'.tmp',clockFile);}}catch(e){if(e.code!=='ENOENT')throw e;}
 }
}
function budget(start,now=Date.now()){const remaining=90*60e3-(now-start);if(remaining<=0)throw Error('TOTAL_RUN_TIMEOUT');return Math.min(240000,remaining);}
module.exports={begin,allowed,fail,budget};
