const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {recover,contracts,signature}=require('./relic-recovery.cjs');
const root=path.join(require('./data-root.cjs'),'artifacts');
const terminal=e=>/CONTROL_STOPPED|BROWSER_HOST_EXITED|Target .*closed|browser.*closed|TOTAL.*TIMEOUT|WAIT_TIMEOUT|NO_PROGRESS_TIMEOUT|DAILY_20_MINUTE_TIMEOUT|RECOVERY_BUDGET_EXHAUSTED/i.test(e);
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
 return allowed;
}
async function run({adapter,stage,execute,io,storage,agent,now=Date.now}){
 const file=path.join(root,'recovery',stage+'.json');
 const load=storage?.load|| (async()=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return null;}});
 const save=storage?.save|| (async c=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file+'.tmp',JSON.stringify(c,null,2));await fs.rename(file+'.tmp',file);});
 let c=await load();if(!c||c.epoch!==adapter.epoch)c={runId:randomUUID(),epoch:adapter.epoch,stage,history:[],agentCalls:0,recoveryAttempts:0,status:'running'};
 if(c.status==='needs_attention')throw Error('RECOVERY_STOPPED:'+stage+':'+(c.error||'agent_requested_stop'));
 let result,reason;
 try{result=await execute();}catch(e){if(terminal(e.message))throw e;reason='operation_error:'+e.message.slice(0,400);}
 if(result?.ready||result?.context?.status==='completed'){c.status='completed';await save(c);return result;}
 let task=result?.context;
 if(!task&&reason&&stage!=='login'&&!storage){try{task=JSON.parse(await fs.readFile(path.join(root,stage,'context.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}}
 if(task?.status==='needs_attention'){
  // needs_attention can also be a recoverable recognition failure. Only a
  // proven exhausted budget or explicit agent stop may bypass recovery.
  if(stage==='relic'&&(['RECOVERY_BUDGET_EXHAUSTED','RECOVERY_AGENT_STOPPED'].includes(task.error)||task.history?.at(-1)?.decision?.action==='stop'))return result||{context:task};
  if(/LOGIN_INPUT_REQUIRED/.test(task.error||''))return result;
  if(task.error==='CLAIM_RETRY_EXHAUSTED')return result;
  reason=task.error||'task_needs_attention';
 }
 if(task&&['timed_out','paused','failed'].includes(task.status))return result;
 if(!reason&&stage!=='login'){c.failures=0;delete c.failureKey;await save(c);return result;}
 const o=reason?await io.observe(adapter):(result?.observation||adapter.latest||await io.observe(adapter)),screen=o.screens?.[0]?.name||'unknown';
 const key=screen+':'+signature(o);
 if(c.signature!==key){c.signature=key;c.since=now();}
 if(stage==='login'&&!result?.inputRequired&&!['queue','loading','login','sms_wait','code_rejected'].includes(screen)&&now()-c.since>=15000)reason||='login_no_progress';
 if(!reason){c.failures=0;delete c.failureKey;await save(c);return result;}
 // Count consecutive failures of the same operation, not unrelated transition races.
 const failureKey=[reason,screen,task?.pending?.screen,task?.pending?.command?.action,task?.pending?.command?.label,task?.pending?.command?.key].join('|');
 if(c.failureKey!==failureKey){c.failures=0;c.failureKey=failureKey;}
 c.failures=(c.failures||0)+1;c.reason=reason;c.taskContext=task||c.taskContext;c.lastObservation=o.screenshot;
 // A single stale frame or click race gets another observation before escalation.
 if(reason.startsWith('operation_error:')&&c.failures<2){await save(c);return stage==='login'?{ready:false,screen,recovering:true}:{context:{...(task||{}),status:'waiting_for_recovery',phase:screen}};}
 c.recoveryStartedAt??=now();
 if(now()-c.recoveryStartedAt>=180000){c.status='needs_attention';c.error='RECOVERY_BUDGET_EXHAUSTED';await save(c);throw Error('RECOVERY_STOPPED:'+stage+':'+c.error);}
 const f=stage==='relic'?require('./relic-workflow.cjs').recognize(o):{screen,labels:o.targets.map(t=>t.label)};
 if(Object.keys(actions(o,f,c)).length===0){c.status='needs_attention';c.error='RECOVERY_NO_SAFE_ACTION';await save(c);throw Error('RECOVERY_STOPPED:'+stage+':'+c.error);}
 let applied=false;
 await recover({adapter,io,c,o,f,persist:save,reason,agent,directory:path.join(root,'recovery'),buildContracts:actions,
  revalidate:({fresh,decision,allowed})=>{
   // Only navigation keys may tolerate irrelevant OCR drift; resource actions retain strict checks.
   const command=allowed[decision.action]?.command;
   if(command?.action!=='key'||command.key!=='Escape'||fresh.epoch!==o.epoch||JSON.stringify(fresh.size)!==JSON.stringify(o.size)||fresh.quality?.usable===false||fresh.viewportStable===false)return false;
   if(['notice','disconnected','login','sms_wait','agreement','compatibility_error'].includes(fresh.screens?.[0]?.name)||fresh.targets.some(t=>t.source==='dom'))return false;
   const recognized=stage==='commission'?require('./commission-workflow.cjs').recognize(fresh):fresh.screens?.[0]?.name;
   const original=stage==='commission'?require('./commission-workflow.cjs').recognize(o):o.screens?.[0]?.name;
   if(!recognized||recognized==='unknown'||recognized!==original)return false;
   const next=actions(fresh,{screen:recognized,labels:fresh.targets.map(t=>t.label)},c)[decision.action];
   return !!next&&JSON.stringify(next.command)===JSON.stringify(command)&&next.expected.includes(decision.expected);
  },
  prompt:path.join(__dirname,'../prompts/daily-recovery.md'),
  issue:async(command,expected,fresh)=>{await io.handle(adapter,{...command,observationId:fresh.id,reason:'daily-agent:'+stage});applied=true;c.history.push({type:'recovery_action',command,expected,observationId:fresh.id});}});
 if(c.status==='needs_attention')throw Error('RECOVERY_STOPPED:'+stage+':'+(c.error||'agent_requested_stop'));
 if(applied){
  c.failures=0;c.since=now();
  if(task){task.status='running';task.pending=null;task.waitSince=null;delete task.error;
   if(storage?.resume)await storage.resume(task);
   else{const p=path.join(root,stage,'context.json');await fs.writeFile(p+'.tmp',JSON.stringify(task,null,2));await fs.rename(p+'.tmp',p);}
  }
  await save(c);
 }
 return stage==='login'?{ready:false,screen,recovering:true,agentCalls:c.agentCalls}:{context:{...(task||{}),status:'waiting_for_recovery',phase:screen,agentCalls:c.agentCalls}};
}
module.exports={run,actions,terminal};
