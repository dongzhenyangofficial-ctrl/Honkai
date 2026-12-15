const assert=require('node:assert/strict');
const {run,actions}=require('../src/daily-recovery.cjs');
const copy=x=>structuredClone(x);
function fixture(stage){
 let state=null,calls=0,executed=0,resumed=null;
 let o={id:'one',epoch:'test',screens:[{name:'notice'}],targets:[{label:'我知道了',source:'dom'}],size:{width:1440,height:810},screenshot:'fixture.png'};
 const storage={load:async()=>copy(state),save:async c=>{state=copy(c);},resume:async c=>{resumed=copy(c);}};
 const io={observe:async()=>copy(o),handle:async()=>{executed++;o={...o,id:'two',screens:[{name:'world'}],targets:[]};}};
 const agent={decide:async request=>{calls++;assert.equal(request.context.stage,stage);assert.ok(request.allowedActions.includes('dismiss_notice'));return {observationId:request.observation.id,action:'dismiss_notice',expected:'world',reason:'visible notice'};}};
 return {args:{stage,adapter:{epoch:'test'},storage,io,agent},get state(){return state;},get calls(){return calls;},get executed(){return executed;},get resumed(){return resumed;}};
}
(async()=>{
 for(const stage of ['login','commission','relic','activity']){
  const f=fixture(stage);const execute=async()=>{throw Error('locator.click: Timeout 1500ms exceeded');};
  await run({...f.args,execute});assert.equal(f.calls,0);
  await run({...f.args,execute});assert.equal(f.calls,1);assert.equal(f.executed,1);
  assert.equal(f.state.status,'running');assert.equal(f.state.history.at(-1).type,'recovery_action');
  const normal=stage==='login'?{ready:true}:{context:{status:'completed'}};
  assert.deepEqual(await run({...f.args,execute:async()=>normal}),normal);assert.equal(f.calls,1);assert.equal(f.state.status,'completed');
 }
 for(const stage of ['commission','relic','activity']){
  const f=fixture(stage),task={runId:'task',status:'needs_attention',error:'UNKNOWN_SCREEN',claimVerified:false,rewardConfirmed:false,pending:{action:'old'}};
  await run({...f.args,execute:async()=>({context:copy(task)})});
  assert.equal(f.calls,1);assert.equal(f.resumed.status,'running');assert.equal(f.resumed.claimVerified,false);assert.equal(f.resumed.rewardConfirmed,false);
 }
 for(const error of ['RECOVERY_BUDGET_EXHAUSTED','RECOVERY_AGENT_STOPPED']){
  const f=fixture('relic'),result={context:{status:'needs_attention',error}};
  assert.deepEqual(await run({...f.args,execute:async()=>result}),result);assert.equal(f.calls,0);
 }
 for(const stage of ['login','commission']){
  const legacy=fixture(stage),priorHistory=[{type:'legacy_unknown_check',observation:'legacy.png'}];
  await legacy.args.storage.save({runId:'legacy-run',epoch:'test',stage,history:copy(priorHistory),agentCalls:0,recoveryAttempts:0,status:'needs_attention',error:'RECOVERY_NO_SAFE_ACTION'});
  const execute=stage==='login'?async()=>{throw Error('WAIT_TIMEOUT:unknown');}:async()=>({context:{status:'needs_attention',error:'UNKNOWN_SCREEN',claimVerified:false}});
  await run({...legacy.args,execute});
  assert.equal(legacy.calls,1);assert.equal(legacy.executed,1);assert.equal(legacy.state.status,'running');assert.equal(legacy.state.error,undefined);assert.equal(legacy.state.runId,'legacy-run');assert.deepEqual(legacy.state.history[0],priorHistory[0]);
 }
 for(const error of ['RECOVERY_AGENT_STOPPED','RECOVERY_BUDGET_EXHAUSTED']){
  const latched=fixture('login'),stored={runId:'latched-run',epoch:'test',stage:'login',history:[],agentCalls:1,recoveryAttempts:1,status:'needs_attention',error};let executeCalls=0;
  await latched.args.storage.save(stored);
  await assert.rejects(run({...latched.args,execute:async()=>{executeCalls++;throw Error('WAIT_TIMEOUT:unknown');}}),new RegExp(error));
  assert.equal(executeCalls,0);assert.equal(latched.calls,0);assert.equal(latched.executed,0);assert.deepEqual(latched.state,stored);
 }
 const stale=fixture('login');stale.args.agent.decide=async r=>({observationId:'obsolete',action:'dismiss_notice',expected:'world',reason:'bad'});
 for(let i=0;i<2;i++)await run({...stale.args,execute:async()=>{throw Error('click failed');}});
 assert.equal(stale.executed,0);assert.equal(stale.state.error,'STALE_AGENT_RESPONSE');
 const stop=fixture('activity');stop.args.agent.decide=async r=>({observationId:r.observation.id,action:'stop',expected:'none',reason:'cannot recover'});
 await assert.rejects(run({...stop.args,execute:async()=>({context:{status:'needs_attention'}})}),/RECOVERY_STOPPED/);
 let attempted=false;
 await assert.rejects(run({...stop.args,execute:async()=>{attempted=true;}}),/RECOVERY_STOPPED/);assert.equal(attempted,false);
 for(const reason of ['CONTROL_STOPPED','TOTAL_RUN_TIMEOUT','BROWSER_HOST_EXITED','RECOVERY_AGENT_STOPPED','MONTHLY_REWARD_UNCONFIRMED','Target page, context or browser has been closed']){
  const f=fixture('login');await assert.rejects(run({...f.args,execute:async()=>{throw Error(reason);}}));assert.equal(f.calls,0);
 }
 const world={id:'world',epoch:'test',screens:[{name:'world'}],targets:[],size:{width:1440,height:810}};
 const menu=fixture('commission');menu.args.io.observe=async()=>copy(world);
 menu.args.agent.decide=async r=>{assert.ok(r.allowedActions.includes('open_phone'));return {observationId:'world',action:'open_phone',expected:'phone_menu'};};
 await run({...menu.args,execute:async()=>({context:{status:'needs_attention',error:'MENU_TRANSITION_NOT_CONFIRMED'}})});assert.equal(menu.executed,1);
 const empty=fixture('commission');empty.args.io.observe=async()=>({...world,screens:[]});
 let emptyCalls=0;
 empty.args.agent.decide=async r=>{emptyCalls++;assert.deepEqual(r.allowedActions,[]);assert.deepEqual(r.contracts,{});return {observationId:r.observation.id,action:'wait',expected:'none',reason:'inspect unknown screen'};};
 const emptyResult=await run({...empty.args,execute:async()=>({context:{status:'needs_attention',error:'UNKNOWN'}})});
 assert.equal(emptyCalls,1);assert.equal(empty.executed,0);assert.equal(empty.state.status,'waiting_for_recovery');assert.equal(emptyResult.context.status,'waiting_for_recovery');
 assert.equal(empty.resumed,null);assert.equal(empty.state.history.at(-1).decision.action,'wait');
 const actualNow=Date.now;let clock=1000000;
 Date.now=()=>clock;
 try{
  const monthly=fixture('login');
  const monthlyObservation={...world,screens:[{name:'monthly'}],targets:[{label:'列车补给'},{label:'点击领取今日补给'}]};
  const monthlyResult={ready:false,screen:'monthly',monthlyPending:true,observation:monthlyObservation};
  const monthlyArgs={...monthly.args,now:()=>clock,execute:async()=>monthlyResult};
  await run(monthlyArgs);
  clock+=16000;
  assert.equal(await run(monthlyArgs),monthlyResult);
  assert.equal(monthly.calls,0);
  await assert.rejects(run({...monthlyArgs,execute:async()=>{throw Error('MONTHLY_REWARD_UNCONFIRMED');}}),/MONTHLY_REWARD_UNCONFIRMED/);
  assert.equal(monthly.calls,0);

  const localLogin=fixture('login');
  localLogin.args.adapter.entryGuard={status:'timed_out',error:'WAIT_TIMEOUT:unknown',startedAt:clock-100000,stoppedAt:clock-1000,stopEvidence:'old.png',runtime:{waitKey:'unknown',waitSince:clock-15000,lastProgressAt:clock-15000}};
  const loginStartedAt=localLogin.args.adapter.entryGuard.startedAt;
  const localLoginResult=await run({...localLogin.args,now:()=>clock,execute:async()=>{throw Error('WAIT_TIMEOUT:unknown');}});
  assert.equal(localLogin.calls,1);assert.equal(localLogin.executed,1);assert.equal(localLoginResult.ready,false);
  const entryGuard=localLogin.args.adapter.entryGuard;
  assert.equal(entryGuard.status,'running');assert.equal(entryGuard.error,undefined);assert.equal(entryGuard.startedAt,loginStartedAt);assert.equal(entryGuard.stoppedAt,undefined);assert.equal(entryGuard.stopEvidence,undefined);
  assert.deepEqual(entryGuard.runtime,{waitKey:null,waitSince:clock,lastProgressAt:clock});
  assert.deepEqual(await run({...localLogin.args,now:()=>clock,execute:async()=>({ready:true})}),{ready:true});assert.equal(localLogin.calls,1);
  const localTask=fixture('commission'),timedOutTask={runId:'timeout-task',status:'timed_out',error:'WAIT_TIMEOUT:unknown',startedAt:clock-100000,claimVerified:false,rewardConfirmed:false,rewardEvidence:{screenshot:'unclaimed.png'},history:[{type:'claim_check',verified:false}],pending:{action:'old'},runtime:{waitKey:'unknown',waitSince:clock-15000,lastProgressAt:clock-15000}};
  await run({...localTask.args,now:()=>clock,execute:async()=>({context:copy(timedOutTask)})});
  assert.equal(localTask.calls,1);assert.equal(localTask.executed,1);assert.equal(localTask.resumed.status,'running');assert.equal(localTask.resumed.error,undefined);assert.equal(localTask.resumed.pending,null);
  assert.equal(localTask.resumed.startedAt,timedOutTask.startedAt);assert.equal(localTask.resumed.claimVerified,false);assert.equal(localTask.resumed.rewardConfirmed,false);
  assert.deepEqual(localTask.resumed.rewardEvidence,timedOutTask.rewardEvidence);assert.deepEqual(localTask.resumed.history,timedOutTask.history);assert.deepEqual(localTask.resumed.runtime,{waitKey:null,waitSince:clock,lastProgressAt:clock});
  const terminalTask=fixture('commission'),totalTimeoutResult={context:{status:'timed_out',error:'TOTAL_RUN_TIMEOUT'}};
  assert.deepEqual(await run({...terminalTask.args,now:()=>clock,execute:async()=>totalTimeoutResult}),totalTimeoutResult);assert.equal(terminalTask.calls,0);assert.equal(terminalTask.executed,0);
  // Keep the saved team screen's important OCR landmarks in memory; the test
  // must not depend on an untracked live-account observation or screenshot.
  const teamObservation={id:'ordinary-team',epoch:'test',screens:[],size:{width:1440,height:900},screenshot:'ordinary-team.png',quality:{usable:true},viewportStable:true,targets:[
   {label:'队伍',x:93.5,y:83.5,source:'ocr'}, {label:'建议属性',x:1296.5,y:151.25,source:'ocr'},
   {label:'常用队伍',x:173.5,y:792,source:'ocr'}, {label:'支援',x:809,y:789,source:'ocr'},
   {label:'快速编队',x:986,y:788.5,source:'ocr'}, {label:'开始挑战',x:1257,y:788.5,source:'ocr'},
   {label:'UID:123456789',x:74,y:841.5,source:'ocr'}
  ]};
  const team=fixture('login'),taskEvidence={claimVerified:false,rewardConfirmed:false,consumed:null,currentStamina:null,completedBattles:[]};let teamCalls=0,teamInputs=[];
  await team.args.storage.save({runId:'team-recovery',epoch:'test',stage:'login',history:[],agentCalls:0,recoveryAttempts:0,status:'running',taskContext:copy(taskEvidence)});
  team.args.io.observe=async()=>({...copy(teamObservation),id:'ordinary-team-fresh',targets:teamObservation.targets.map(t=>({...t,x:t.x+9}))});
  team.args.io.handle=async(_adapter,command)=>{teamInputs.push(copy(command));assert.equal(command.intent,'close_menu');assert.equal(command.action,'key');assert.equal(command.key,'Escape');};
  team.args.agent.decide=async r=>{teamCalls++;assert.equal(r.reason,'login_no_progress');assert.equal(r.recognition.screen,'team');assert.deepEqual(r.allowedActions,['close_menu']);assert.equal(r.contracts.inspect_game_menu,undefined);assert.deepEqual(r.context.taskContext,taskEvidence);return {observationId:r.observation.id,action:'close_menu',expected:'world',reason:'ordinary team menu'};};
  await run({...team.args,now:()=>clock,execute:async()=>({ready:false,screen:'unknown',observation:copy(teamObservation)})});assert.equal(teamCalls,0);
  clock+=15000;
  const teamResult=await run({...team.args,now:()=>clock,execute:async()=>({ready:false,screen:'unknown',observation:copy(teamObservation)})});
  assert.equal(teamCalls,1);assert.equal(teamInputs.length,1);assert.equal(teamResult.ready,false);assert.equal(teamResult.screen,'team');assert.equal(team.state.status,'running');assert.deepEqual(team.state.taskContext,taskEvidence);
  const resumedLogin={ready:true,screen:'world',observation:copy(world)};
  assert.deepEqual(await run({...team.args,now:()=>clock,execute:async()=>resumedLogin}),resumedLogin);assert.equal(teamCalls,1);assert.deepEqual(team.state.taskContext,taskEvidence);
  const special=fixture('login'),specialObservation={...copy(teamObservation),id:'special-plane',screenshot:'special-plane.png',targets:[{label:'第一位面',x:80,y:80,source:'ocr'},{label:'事件',x:1200,y:100,source:'ocr'},{label:'调查',x:600,y:500,source:'ocr'},{label:'UID:123456789',x:74,y:841.5,source:'ocr'}]};let specialCalls=0,specialInputs=[];
  special.args.io.observe=async()=>copy(specialObservation);
  special.args.io.handle=async(_adapter,command)=>{specialInputs.push(copy(command));assert.equal(command.intent,'inspect_game_menu');assert.equal(command.action,'key');assert.equal(command.key,'Escape');};
  special.args.agent.decide=async r=>{specialCalls++;assert.equal(r.recognition.screen,'unknown');assert.deepEqual(r.allowedActions,['inspect_game_menu']);return {observationId:r.observation.id,action:'inspect_game_menu',expected:'other_menu',reason:'inspect special plane HUD'};};
  const specialResult=await run({...special.args,now:()=>clock,execute:async()=>{throw Error('WAIT_TIMEOUT:unknown');}});
  assert.equal(specialCalls,1);assert.equal(specialInputs.length,1);assert.equal(specialResult.ready,false);assert.equal(specialResult.screen,'unknown');assert.equal(special.state.status,'running');assert.equal(special.state.claimVerified,undefined);assert.equal(special.state.rewardConfirmed,undefined);
  const unknown=fixture('login');let agentCalls=0,observation;
  unknown.args.io.observe=async()=>copy(observation);
  unknown.args.agent.decide=async r=>{agentCalls++;assert.equal(r.reason,'login_no_progress');assert.equal(r.context.stage,'login');assert.deepEqual(r.allowedActions,[]);return {observationId:r.observation.id,action:'wait',expected:'none',reason:'unknown event screen'};};
  for(const elapsed of [0,5000,10000,14999,15000]){
   clock=1000000+elapsed;
   observation={...world,id:'unknown-'+elapsed,screens:[{name:'unknown'}],screenshot:'unknown-'+elapsed+'.png',targets:[
    {label:'第一位面 事件 '+elapsed,x:100+elapsed/100,y:200+elapsed/100,source:'ocr'},
    {label:elapsed%2?'网络差':(40+elapsed/1000)+'ms',x:1200,y:40,source:'ocr'}
   ]};
   const result=await run({...unknown.args,now:()=>clock,execute:async()=>({ready:false,observation:copy(observation)})});
   assert.equal(agentCalls,elapsed<15000?0:1);assert.equal(unknown.executed,0);assert.equal(result.ready,false);
  }
  assert.equal(unknown.state.status,'waiting_for_recovery');assert.equal(unknown.state.recoveryAttempts,1);assert.equal(unknown.state.history.at(-1).decision.action,'wait');
  clock=1044999;
  await run({...unknown.args,now:()=>clock,execute:async()=>({ready:false,observation:copy(observation)})});
  assert.equal(agentCalls,1);assert.equal(unknown.executed,0);assert.equal(unknown.state.recoveryAttempts,1);
  clock=1045000;
  await run({...unknown.args,now:()=>clock,execute:async()=>({ready:false,observation:copy(observation)})});
  assert.equal(agentCalls,2);assert.equal(unknown.executed,0);assert.equal(unknown.state.recoveryAttempts,2);
  clock=1075000;
  await run({...unknown.args,now:()=>clock,execute:async()=>({ready:false,observation:copy(observation)})});
  assert.equal(agentCalls,3);assert.equal(unknown.state.recoveryAttempts,3);
  clock=1105000;
  await assert.rejects(run({...unknown.args,now:()=>clock,execute:async()=>({ready:false,observation:copy(observation)})}),/RECOVERY_BUDGET_EXHAUSTED/);
  assert.equal(agentCalls,3);assert.equal(unknown.executed,0);assert.equal(unknown.state.error,'RECOVERY_BUDGET_EXHAUSTED');
  const unknownStop=fixture('login');let stopCalls=0,executeCalls=0;
  unknownStop.args.io.observe=async()=>({...world,id:'unknown-stop',screens:[{name:'unknown'}],targets:[]});
  unknownStop.args.agent.decide=async r=>{stopCalls++;assert.deepEqual(r.allowedActions,[]);return {observationId:r.observation.id,action:'stop',expected:'none',reason:'cannot progress safely'};};
  const failedExecute=async()=>{executeCalls++;throw Error('unknown event input failed');};
  await run({...unknownStop.args,now:()=>clock,execute:failedExecute});
  await assert.rejects(run({...unknownStop.args,now:()=>clock,execute:failedExecute}),/RECOVERY_AGENT_STOPPED/);
  assert.equal(stopCalls,1);assert.equal(unknownStop.executed,0);assert.equal(unknownStop.state.status,'needs_attention');assert.equal(unknownStop.state.error,'RECOVERY_AGENT_STOPPED');
  await assert.rejects(run({...unknownStop.args,now:()=>clock,execute:failedExecute}),/RECOVERY_AGENT_STOPPED/);
  assert.equal(executeCalls,2);assert.equal(stopCalls,1);
 }finally{Date.now=actualNow;}
 const inspectable={...world,id:'inspectable',screens:[{name:'unknown'}],quality:{usable:true},viewportStable:true,targets:[{label:'UID:123456789',source:'ocr'},{label:'第一位面',source:'ocr'},{label:'事件',source:'ocr'},{label:'调查',source:'ocr'}]};
 const inspectActions=o=>actions(o,{screen:o.screens[0]?.name||'unknown',labels:o.targets.map(t=>t.label)},{stage:'login'});
 assert.deepEqual(inspectActions(inspectable).inspect_game_menu,{command:{action:'key',key:'Escape',requiredLabels:['UID:123456789'],intent:'inspect_game_menu'},expected:['other_menu','world'],precondition:'Visible labels on the current screenshot; revalidated before execution.'});
 for(const unsafe of [
  {...inspectable,quality:{usable:false}}, {...inspectable,quality:undefined}, {...inspectable,viewportStable:false},
  {...inspectable,targets:inspectable.targets.filter(t=>!t.label.startsWith('UID:'))},
  {...inspectable,targets:inspectable.targets.slice(0,3)},
  {...inspectable,screens:[{name:'notice'}]},
  {...inspectable,targets:[...inspectable.targets,{label:'云游戏',source:'dom'}]},
  ...['购买','兑换','充值','开拓力补充','强化','升级','分解','丢弃','叠影','出售','确认','取消','放弃','终止','加载','正在连接'].map(label=>({...inspectable,targets:[...inspectable.targets,{label,source:'ocr'}]}))
 ])assert.equal(inspectActions(unsafe).inspect_game_menu,undefined);
 assert.equal(actions(inspectable,{screen:'unknown',labels:inspectable.targets.map(t=>t.label)},{stage:'commission'}).inspect_game_menu,undefined);
 console.log('PASS daily recovery: four stages, legacy pre-agent latch migration, local timeout resume, rich team recognition and special HUD probe, unknown agent wait/stop, OCR drift deadline, cooldown and budget, stale decision, stop latch, terminal exclusions');
})().catch(e=>{console.error(e);process.exitCode=1;});
