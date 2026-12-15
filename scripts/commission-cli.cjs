const fs=require('node:fs/promises'),path=require('node:path');
(async()=>{
 const root=require('../src/data-root.cjs'),lock=path.join(root,'artifacts/relic/runner.lock');
 await fs.mkdir(path.dirname(lock),{recursive:true});
 try{await fs.writeFile(lock,String(process.pid),{flag:'wx'});}catch(e){throw Error('BROWSER_TASK_LOCKED: stop the other runner first; inspect stale locks before removal');}
 try{
  const lifecycle=require('../src/runner-lifecycle.cjs');await lifecycle.begin();
  const connection=JSON.parse(await fs.readFile(path.join(root,'artifacts/host/visible-connection.json'),'utf8'));
  const request=async body=>{const r=await fetch('http://127.0.0.1:'+connection.port+'/task',{method:'POST',headers:{Authorization:'Bearer '+connection.token,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});if(!r.ok)throw Error(await r.text());return r.json();};
  await request({action:'commission_initialize',resume:process.argv.includes('--resume')});
  while(true){const {context:c}=await request({action:'commission_tick'});console.log(JSON.stringify({task:c.task,status:c.status,phase:c.phase,error:c.error}));if(c.status!=='running')break;await new Promise(r=>setTimeout(r,require('../src/poll-policy.cjs').delay(c)));}
 }catch(e){await require('../src/runner-lifecycle.cjs').fail('commission',e);throw e;}finally{await fs.unlink(lock).catch(()=>{});}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
