// Dependency-injected daily sequence for offline end-to-end recovery tests.
async function run({req,load,save,stage=async()=>{},emit=()=>{},wait=ms=>new Promise(r=>setTimeout(r,ms)),settings={},repeatRelic=false,recheckBlocked=false,day,checkDay=()=>{},attemptId=require('node:crypto').randomUUID()}){
 let state=await load()||{date:day,timeZone:'Asia/Shanghai',commission:{status:'pending'},relic:{status:'pending'}};
 if(!repeatRelic&&['completed','partial'].includes(state.status))return state;
 if(state.status==='blocked'&&!recheckBlocked)return state;
 state.status='running';delete state.error;delete state.failure;
 if(repeatRelic){state.relic={status:'pending'};if(state.activity?.status==='partial')state.activity={status:'pending'};}
 await save(state);
 const request=async body=>{checkDay();return req(body);};
 const poll=async c=>wait(require('./poll-policy.cjs').delay(c));
 await stage('login');await request({action:'daily_begin',attemptId});
 while(true){const entry=await request({action:'ensure_scene'});if(entry.ready)break;emit({task:'login',phase:entry.screen,message:entry.message,status:entry.inputRequired?'LOGIN_INPUT_REQUIRED':'running',agentCalls:entry.agentCalls,recoveryStatus:entry.recoveryStatus,error:entry.error});await wait(entry.inputRequired?3000:1000);}
 if(!require('./daily-state.cjs').shouldSkipCommission(state,day)){
  await stage('commission');const initial=await request({action:'commission_initialize',resume:!!state.commission?.runId});state.commission={status:'running',runId:initial.runId};await save(state);
  while(true){const {context:c}=await request({action:'commission_tick'});emit({task:'commission',phase:c.phase,status:c.status,error:c.error});
   if(c.status==='completed'){state.commission={status:'completed',runId:c.runId,outcome:c.claimVerified?'claimed':'checked_no_rewards',completedAt:new Date().toISOString(),evidence:c.postClaimEvidence||c.emptyEvidence};await save(state);break;}
   if(!['running','waiting_for_recovery'].includes(c.status)){state.commission.status=c.status;await save(state);throw Error('COMMISSION_'+c.status);}
   await poll(c);
  }
 }
 if(state.relic?.status!=='completed'&&(recheckBlocked||state.relic?.error!=='RELIC_INVENTORY_FULL'||state.relic?.status!=='blocked')){
  await stage('relic');const resume=!!state.relic?.runId;
  const initial=await request({action:'initialize',dungeon:resume?undefined:settings.dungeon,resume,challengeLimit:resume?undefined:settings.runs||undefined});
  state.relic={...state.relic,status:'running',runId:initial.runId,dungeon:initial.dungeon};await save(state);
  while(true){const {context:c}=await request({action:'tick'});emit({task:'relic',phase:c.phase,status:c.status,error:c.error,stamina:c.stamina,batch:c.batch,auto:c.autoState||'unknown',agentCalls:c.agentCalls});
   Object.assign(state.relic,{status:c.status,error:c.error,dungeon:c.dungeon,settingsLocked:!!c.settingsLocked,evidence:c.completionEvidence||c.blockedEvidence,stamina:c.stamina,threshold:c.stopThreshold});await save(state);
   if(!['running','auto_ready','waiting_for_evidence','waiting_for_recovery','needs_input'].includes(c.status))break;await poll(c);
  }
  if(state.relic.status!=='completed'&&!(state.relic.status==='blocked'&&state.relic.error==='RELIC_INVENTORY_FULL'))throw Error('RELIC_'+state.relic.status+(state.relic.error?':'+state.relic.error:''));
 }
 if(state.activity?.status!=='completed'){
  await stage('activity');await request({action:'activity_initialize'});state.activity={status:'running'};await save(state);
  while(true){const {context:c}=await request({action:'activity_tick'});emit({task:'activity',phase:c.phase,status:c.status,error:c.error});state.activity={status:c.status,runId:c.runId,evidence:c.rewardEvidence,value:c.value};await save(state);
   if(['completed','partial'].includes(c.status))break;if(!['running','waiting_for_recovery'].includes(c.status))throw Error('ACTIVITY_'+c.status);await poll(c);
  }
 }
 await stage('closing');await request({action:'daily_finish'});
 state.status=state.relic.status==='blocked'?'blocked':state.activity?.status==='completed'?'completed':'partial';await save(state);return state;
}
module.exports={run};
