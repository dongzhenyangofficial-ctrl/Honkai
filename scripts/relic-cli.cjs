const fs=require('node:fs/promises'),path=require('node:path');
(async()=>{
  const root=require('../src/data-root.cjs'),dir=path.join(root,'artifacts/relic');
  const connection=JSON.parse(await fs.readFile(path.join(root,'artifacts/host/visible-connection.json'),'utf8'));
  const request=async input=>{
    const response=await fetch('http://127.0.0.1:'+connection.port+'/task',{method:'POST',headers:{Authorization:'Bearer '+connection.token,'Content-Type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(input.action==='tick'?240000:60000)});
    const result=await response.json();if(!response.ok)throw Error(result.error);return result;
  };
  if(process.argv[2]!=='run'){
    const input=process.argv[2]==='code'?{action:'input',code:process.env.HONKAI_CODE}:process.argv[2]==='phone'?{action:'input',phone:process.env.HONKAI_PHONE}:process.argv[2]==='pause'?{action:'pause'}:process.argv[2]?JSON.parse(await fs.readFile(process.argv[2],'utf8')):{action:'observe'};
    if(['click','key','drag','scroll'].includes(input.action)&&!input.observationId)input.observationId=JSON.parse(await fs.readFile(path.join(dir,'latest.json'),'utf8')).id;
    console.log(JSON.stringify(await request(input),null,2));return;
  }
  await fs.mkdir(dir,{recursive:true});const lock=path.join(dir,'runner.lock');
  try{await fs.writeFile(lock,String(process.pid),{flag:'wx'});}
  catch(e){
    if(e.code!=='EEXIST')throw e;
    const pid=Number(await fs.readFile(lock,'utf8'));let alive=true;try{process.kill(pid,0);}catch{alive=false;}
    if(alive)throw Error('RELIC_RUNNER_ALREADY_ACTIVE');
    await fs.unlink(lock);await fs.writeFile(lock,String(process.pid),{flag:'wx'});
  }
  try{
    await require('../src/runner-lifecycle.cjs').begin();
    const c=await request({action:'initialize',resume:process.argv.includes('--resume'),phone:process.env.HONKAI_PHONE});
    console.log(JSON.stringify({runId:c.runId,resumed:process.argv.includes('--resume'),context:path.join(dir,'runs',c.runId,'context.json')}));
    while(true){
      const r=await request({action:'tick'}),c=r.context;
      console.log(JSON.stringify({phase:c.phase,status:c.status,stamina:c.stamina,batch:c.batch,auto:c.autoState||'unknown',inputReason:c.inputReason,agentCalls:c.agentCalls,error:c.error,screenshot:r.observation.screenshot}));
      if(c.status==='auto_ready'&&process.argv.includes('--until-auto'))break;
      if(!['running','auto_ready','waiting_for_evidence','waiting_for_recovery','needs_input'].includes(c.status)){if(['blocked','needs_attention'].includes(c.status))process.exitCode=1;break;}
      await new Promise(r=>setTimeout(r,require('../src/poll-policy.cjs').delay(c)));
    }
  }catch(e){await require('../src/runner-lifecycle.cjs').fail('relic',e);throw e;}finally{await fs.unlink(lock).catch(()=>{});}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
