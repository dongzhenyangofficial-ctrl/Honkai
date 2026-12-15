const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {recover,contracts,signature}=require('./relic-recovery.cjs');
const root=path.join(require('./data-root.cjs'),'artifacts');
const terminal=e=>/CONTROL_STOPPED|BROWSER_HOST_EXITED|Target .*closed|browser.*closed|TOTAL.*TIMEOUT|DAILY_20_MINUTE_TIMEOUT|RECOVERY_BUDGET_EXHAUSTED|RECOVERY_AGENT_STOPPED/i.test(e);
const localTimeout=e=>/WAIT_TIMEOUT|NO_PROGRESS_TIMEOUT/i.test(e||'')&&!terminal(e);
function inspectableGame(o){
 const labels=o.targets.map(t=>t.label);
 return (!o.screens?.length||o.screens[0].name==='unknown')&&o.quality?.usable===true&&o.viewportStable!==false&&
  !o.targets.some(t=>['dom','login_dom'].includes(t.source))&&labels.some(t=>/^UID[:：]\d{6,}$/i.test(t))&&
  labels.filter(t=>/[\u4e00-\u9fff]{2,}/.test(t)&&!/^不稳定$|^网络差$/.test(t)).length>=3&&
  !labels.some(t=>/购买|兑换|充值|开拓力|补充|强化|升级|分解|丢弃|叠影|出售|确认|提示|取消|放弃|终止|加载|正在连接/.test(t));
}
function resumeLocalWait(c,now){
 c.status='running';delete c.error;delete c.stoppedAt;delete c.stopEvidence;
 if(c.runtime){c.runtime.waitKey=null;c.runtime.waitSince=now;c.runtime.lastProgressAt=now;}
}
function stopped(stage,c){
 const decision=c.history?.findLast(h=>h.type==='agent_returned')?.decision;
 const detail=c.error==='RECOVERY_AGENT_STOPPED'&&decision?.reason?': '+decision.reason:'';
 return Error('RECOVERY_STOPPED:'+stage+':'+(c.error||'agent_requested_stop')+'; agentCalls='+(c.agentCalls||0)+detail);
}
function actions(o,f,c){
 const allowed=contracts(o,f,c.taskContext||c);
 // Recovery may navigate, but completion flags and resource accounting remain
 // exclusively owned by the task's subsequent observations.
 if(c.stage!=='relic')for(const key of Object.keys(allowed))if(!['close_menu','cancel_refill',...Object.values(require('./login-states.cjs').LOGIN_ACTIONS)].includes(key))delete allowed[key];
 const has=s=>f.labels.includes(s),add=(id,command,expected)=>{allowed[id]={command,expected,precondition:'Visible labels on the current screenshot; revalidated before execution.'};};
 if(c.stage==='commission'&&f.screen==='world'&&!c.taskContext?.exiting&&o.quality?.usable!==false)add('open_phone',{action:'key',key:'Escape',requireScreen:'world',intent:'open_phone'},['phone_menu']);
 const dismiss=require('./reward-popup.cjs').closeCommand(o);
 if(dismiss?.rewardDismiss)add('close_reward',dismiss,['commission','activity','world','phone_menu']);
 if(has('委托')&&has('好友'))add('close_phone',{action:'key',key:'Escape',requiredLabels:['委托','好友']},['world']);
 if(has('星际和平指南'))add('close_guide',{action:'key',key:'Escape',requiredLabels:['星际和平指南']},['world']);
 if(has('委托')&&has('变更委托'))add('close_commission',{action:'key',key:'Escape',requiredLabels:['委托','变更委托']},['world','phone_menu']);
 if(has('每日实训'))add('close_training',{action:'key',key:'Escape',requiredLabels:['每日实训']},['world','guide']);
 const preserving=require('./preserve-progress.cjs').contracts(o,c);
 Object.assign(allowed,preserving);
 // A single reversible menu probe lets the model inspect an unfamiliar HUD.
 // It cannot confirm a dialog, leave/abandon a challenge or spend resources.
 if(c.stage==='login'&&f.screen==='unknown'&&!Object.keys(preserving).length&&inspectableGame(o)){
  const uid=o.targets.find(t=>/^UID[:：]\d{6,}$/i.test(t.label)).label;
  add('inspect_game_menu',{action:'key',key:'Escape',requiredLabels:[uid],intent:'inspect_game_menu'},['other_menu','world']);
 }
 return allowed;
}
async function run({adapter,stage,execute,io,storage,agent,now=Date.now}){
 const file=path.join(root,'recovery',stage+'.json');
 const load=storage?.load|| (async()=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return null;}});
 const save=storage?.save|| (async c=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file+'.tmp',JSON.stringify(c,null,2));await fs.rename(file+'.tmp',file);});
 const attemptId=adapter.dailyAttemptId??null;
 let c=await load();if(!c||c.epoch!==adapter.epoch||(c.attemptId??null)!==attemptId)c={runId:randomUUID(),epoch:adapter.epoch,attemptId,stage,history:[],agentCalls:0,recoveryAttempts:0,status:'running'};
 // Migrate only the old pre-agent latch; an actual agent stop stays terminal.
 if(c.status==='needs_attention'&&c.error==='RECOVERY_NO_SAFE_ACTION'){c.status='running';delete c.error;await save(c);}
 if(c.status==='needs_attention')throw stopped(stage,c);
 let result,reason;
 try{result=await execute();}catch(e){if(terminal(e.message)||e.message==='MONTHLY_REWARD_UNCONFIRMED')throw e;reason=(localTimeout(e.message)?'local_timeout:':'operation_error:')+e.message.slice(0,400);}
 if(result?.ready||result?.context?.status==='completed'){c.status='completed';await save(c);return result;}
 reason||=result?.recoveryReason;
 let task=result?.context;
 if(!task&&reason&&stage!=='login'&&!storage){try{task=JSON.parse(await fs.readFile(path.join(root,stage,'context.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}}
 if(task?.status==='needs_attention'){
  // needs_attention can also be a recoverable recognition failure. Only a
  // proven exhausted budget or explicit agent stop may bypass recovery.
  if(stage==='relic'&&(['RECOVERY_BUDGET_EXHAUSTED','RECOVERY_AGENT_STOPPED','START_CHALLENGE_NOT_ACCEPTED'].includes(task.error)||task.history?.at(-1)?.decision?.action==='stop'))return result||{context:task};
  if(/LOGIN_INPUT_REQUIRED/.test(task.error||''))return result;
  if(task.error==='CLAIM_RETRY_EXHAUSTED')return result;
  reason=task.error||'task_needs_attention';
 }
 if(task?.status==='timed_out'&&localTimeout(task.error))reason=task.error;
 else if(task&&['timed_out','paused','failed','blocked'].includes(task.status))return result;
 if(!reason&&stage!=='login'){c.failures=0;delete c.failureKey;await save(c);return result;}
 const o=reason?await io.observe(adapter):(result?.observation||adapter.latest||await io.observe(adapter));
 const recognition=['login','relic'].includes(stage)?require('./relic-workflow.cjs').recognize(o):{screen:o.screens?.[0]?.name||'unknown',labels:o.targets.map(t=>t.label)};
 const screen=recognition.screen;
 const key=screen+':'+signature(o);
 c.signature=key;
 // OCR labels, network warnings and animated counters are not login progress.
 // Keep the escalation clock monotonic while the screen category is unchanged.
 const progressKey=stage==='login'?screen:key;
 if(c.progressKey!==progressKey){c.progressKey=progressKey;c.since=now();}
 // The monthly handler owns its own deadline and can advance within one screen category.
 if(stage==='login'&&!result?.inputRequired&&!result?.monthlyPending&&!['queue','loading','login','sms_wait','code_rejected'].includes(screen)&&now()-c.since>=15000)reason||='login_no_progress';
 if(!reason){c.failures=0;delete c.failureKey;await save(c);return result;}
 // Count consecutive failures of the same operation, not unrelated transition races.
 const failureKey=[reason,screen,task?.pending?.screen,task?.pending?.command?.action,task?.pending?.command?.label,task?.pending?.command?.key].join('|');
 if(c.failureKey!==failureKey){c.failures=0;c.failureKey=failureKey;}
 c.failures=(c.failures||0)+1;c.reason=reason;c.taskContext=task||c.taskContext;c.lastObservation=o.screenshot;
 // A single stale frame or click race gets another observation before escalation.
 if(reason.startsWith('operation_error:')&&c.failures<2){await save(c);return stage==='login'?{ready:false,screen,recovering:true}:{context:{...(task||{}),status:'waiting_for_recovery',phase:screen}};}
 c.recoveryStartedAt??=now();
 if(now()-c.recoveryStartedAt>=180000){c.status='needs_attention';c.error='RECOVERY_BUDGET_EXHAUSTED';await save(c);throw Error('RECOVERY_STOPPED:'+stage+':'+c.error);}
 const f=recognition;
 let applied=false;
 await recover({adapter,io,c,o,f,persist:save,reason,agent,directory:path.join(root,'recovery'),buildContracts:actions,
  revalidate:({fresh,decision,allowed})=>{
   // Only navigation keys may tolerate irrelevant OCR drift; resource actions retain strict checks.
   const command=allowed[decision.action]?.command;
   if(['leave_preserving_progress','confirm_preserved_exit'].includes(decision.action)){
    if(fresh.epoch!==o.epoch||JSON.stringify(fresh.size)!==JSON.stringify(o.size))return false;
    const next=require('./preserve-progress.cjs').contracts(fresh,c)[decision.action];
    return !!next&&JSON.stringify(next.command)===JSON.stringify(command)&&next.expected.includes(decision.expected);
   }
   if(command?.action!=='key'||command.key!=='Escape'||fresh.epoch!==o.epoch||JSON.stringify(fresh.size)!==JSON.stringify(o.size)||fresh.quality?.usable===false||fresh.viewportStable===false)return false;
   if(['notice','disconnected','login','sms_wait','agreement','compatibility_error'].includes(fresh.screens?.[0]?.name)||fresh.targets.some(t=>t.source==='dom'))return false;
   if(decision.action==='inspect_game_menu')return inspectableGame(fresh)&&actions(fresh,{screen:'unknown',labels:fresh.targets.map(t=>t.label)},c).inspect_game_menu?.command.requiredLabels[0]===command.requiredLabels[0];
   const navigationScreen=frame=>stage==='commission'?require('./commission-workflow.cjs').recognize(frame):['login','relic'].includes(stage)?require('./relic-workflow.cjs').recognize(frame).screen:frame.screens?.[0]?.name;
   const recognized=navigationScreen(fresh),original=navigationScreen(o);
   if(!recognized||recognized==='unknown'||recognized!==original)return false;
   const next=actions(fresh,{screen:recognized,labels:fresh.targets.map(t=>t.label)},c)[decision.action];
   return !!next&&JSON.stringify(next.command)===JSON.stringify(command)&&next.expected.includes(decision.expected);
  },
  prompt:path.join(__dirname,'../prompts/daily-recovery.md'),
  issue:async(command,expected,fresh)=>{await io.handle(adapter,{...command,observationId:fresh.id,reason:'daily-agent:'+stage});applied=true;c.history.push({type:'recovery_action',command,expected,observationId:fresh.id});}});
 if(c.status==='needs_attention')throw stopped(stage,c);
 if(applied){
  c.failures=0;c.since=now();delete c.error;
  if(stage==='login'&&adapter.entryGuard)resumeLocalWait(adapter.entryGuard,now());
  if(task){resumeLocalWait(task,now());task.pending=null;task.waitSince=null;
   if(storage?.resume)await storage.resume(task);
   else{const p=path.join(root,stage,'context.json');await fs.writeFile(p+'.tmp',JSON.stringify(task,null,2));await fs.rename(p+'.tmp',p);}
  }
  await save(c);
 }
 return stage==='login'?{ready:false,screen,recovering:true,recoveryStatus:c.status,agentCalls:c.agentCalls,error:c.error}:{context:{...(task||{}),status:'waiting_for_recovery',phase:screen,agentCalls:c.agentCalls}};
}
module.exports={run,actions,terminal};
