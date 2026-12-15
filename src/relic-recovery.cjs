const path = require('node:path');
const { CodexAgent } = require('./codex-agent.cjs');
function signature(o) {
  return JSON.stringify({epoch:o.epoch,size:o.size,targets:o.targets.filter(t=>!/^\d+ms$|^不稳定$|^网络差$/.test(t.label)).map(t=>[t.label,Math.round((t.x||0)/8),Math.round((t.y||0)/8)])});
}
function contracts(o, f, c) {
  const result={}; const add=(id,command,expected,precondition)=>{result[id]={command,expected,precondition};};
  const has=s=>f.labels.includes(s),s=Math.min(o.size.width/1264,o.size.height/709),left=(o.size.width-1264*s)/2;
  const guide=['guide','guide_index'].includes(f.screen);
  if(f.screen==='result'&&has('退出关卡')){
    const title=f.labels.find(t=>/^(挑战成功|战斗胜利|挑战失败|战斗失败)$/.test(t));
    add('exit_result',{action:'click',label:'退出关卡',intent:'exit_result',requiredLabels:[title,'退出关卡']},['world'],'Observed settlement with exit button; exit and recheck current stamina.');
  }
  const target=o.targets.find(t=>t.label===c.dungeon);
  if(guide&&target&&o.targets.some(t=>t.label==='进入'&&t.x>target.x&&Math.abs(t.y-target.y)<o.size.height*.04))
    add('enter_dungeon',{action:'click',label:'进入',rowLabel:c.dungeon,requiredLabels:[c.dungeon,'生存索引'],intent:'enter_dungeon'},['details'],'The named dungeon and its row entry are visible; left category visibility is irrelevant.');
  if(guide&&has('侵蚀隧洞'))add('open_cavern',{action:'click',label:'侵蚀隧洞',requiredLabels:['侵蚀隧洞'],intent:'open_cavern'},['guide_index'],'Visible category label.');
  if(guide)for(const [id,x,delta]of [['categories_down',295,488],['categories_up',295,-488],['dungeons_up',815,-488],['dungeons_down',815,488]])
    add(id,{action:'scroll',x:left+x*s,y:450*s,delta,count:8,requiredLabels:['生存索引'],intent:id},['guide_index'],'Scroll only the named pane; no resource use.');
  if(f.screen==='world')add('open_guide',{action:'key',key:'F4',intent:'open_guide',requireScreen:'world'},['guide','guide_index'],'Recognized world HUD; recheck before toggling the guide.');
  if(require('./stream-recovery.cjs').eligible(o,c))add('reconnect_stream',{action:'reconnect_stream',intent:'reconnect_stream',unknownSince:c.unknownSince},['loading'],'Unrecognized cloud stream for at least 30 seconds. Only choose when the screenshot is corrupted or frozen; reload this same page once, then reobserve login/game state. Never infer task completion.');
  if(f.screen==='guide') {const t=o.targets.find(t=>t.label==='星际和平指南');add('open_survival',{action:'click',x:t.x+211.5*s,y:t.y+105.5*s,requiredLabels:['星际和平指南'],intent:'open_survival'},['guide_index'],'Guide title visible.');}
  if(['roster','team','other_menu'].includes(f.screen)||has('角色列表')||has('任务'))
    add('close_menu',{action:'key',key:'Escape',intent:'close_menu'},['team','details','world'],'Known navigation menu; close without editing team.');
  if(has('继续战斗'))add('resume_battle',{action:'click',label:'继续战斗',requiredLabels:['继续战斗'],intent:'resume_battle'},['battle'],'Pause menu has continue.');
  if(has('取消')&&has('开拓力补充'))add('cancel_refill',{action:'click',label:'取消',requiredLabels:['取消','开拓力补充'],intent:'cancel_refill'},['details'],'Cancel only; never replenish.');
  if(f.screen==='battle'&&o.relicVision?.speed==='off'&&o.relicVision?.auto==='on')add('disable_auto',{action:'click',...o.relicVision.autoTarget,requireAutoOn:true,intent:'disable_auto'},['battle'],'Disable auto before changing speed; executor rechecks both icons.');
  if(f.screen==='battle'&&o.relicVision?.speed==='off'&&o.relicVision?.auto==='off')add('enable_speed',{action:'click',...o.relicVision.speedTarget,requireSpeedOff:true,intent:'enable_speed'},['battle'],'Speed icon recognized OFF; executor rechecks.');
  if(f.screen==='battle'&&o.relicVision?.auto==='off')add('enable_auto',{action:'click',...o.relicVision.autoTarget,requireAutoOff:true,intent:'enable_auto'},['battle'],'Auto icon positively recognized OFF; executor rechecks. Unknown speed does not prevent restoring auto battle.');
  const login=require('./login-states.cjs').LOGIN_ACTIONS[f.screen];
  if(login&&!['request_sms','submit_code'].includes(login)){
    const spec=require('./workflow.cjs').ACTIONS[login];
    add(login,{action:'login_action',loginAction:login,intent:login},spec.expected,'Recognized login/cloud screen; same shared login executor.');
  }
  // Never give recovery a resource-spending start or a credential action.
  if(c.pending?.action==='开始挑战'||c.pending?.action==='request_sms'||c.pending?.action==='submit_code')return {};
  return result;
}
async function recover({adapter,io,c,o,f,persist,issue,reason,agent,directory,buildContracts=contracts,prompt,revalidate}) {
  const now=Date.now();
  if(c.recoveryAfter&&now<c.recoveryAfter){c.status='waiting_for_recovery';await persist(c);return;}
  if((c.recoveryAttempts||0)>=3){c.status='needs_attention';c.error='RECOVERY_BUDGET_EXHAUSTED';await persist(c);return;}
  const allowed=buildContracts(o,f,c);c.agentCalls=(c.agentCalls||0)+1;c.recoveryAttempts=(c.recoveryAttempts||0)+1;c.status='recovering';
  c.history.push({type:'agent_requested',reason,observation:o.screenshot,allowedActions:Object.keys(allowed)});await persist(c);
  try {
    const backend=agent||new CodexAgent(path.join(directory,'runs',c.runId,'agent'),{prompt:prompt||path.resolve(__dirname,'../prompts/relic-recovery.md'),dynamicActions:true});
    const decision=await backend.decide({observation:o,context:c,recognition:f,reason,allowedActions:Object.keys(allowed),contracts:allowed});
    c.history.push({type:'agent_returned',decision});
    if(decision.observationId!==o.id)throw Error('STALE_AGENT_RESPONSE');
    if(['wait','stop'].includes(decision.action)){
      if(decision.expected!=='none')throw Error('INVALID_AGENT_EXPECTED');
      c.status=decision.action==='stop'?'needs_attention':'waiting_for_recovery';if(decision.action==='stop')c.error='RECOVERY_AGENT_STOPPED';c.recoveryAfter=Date.now()+30000;await persist(c);return;
    }
    if(!allowed[decision.action]||!allowed[decision.action].expected.includes(decision.expected))throw Error('INVALID_AGENT_ACTION');
    const fresh=await io.observe(adapter);
    const streamStillEligible=decision.action==='reconnect_stream'&&fresh.epoch===o.epoch&&JSON.stringify(fresh.size)===JSON.stringify(o.size)&&require('./stream-recovery.cjs').eligible(fresh,c);
    if(signature(fresh)!==signature(o)&&!streamStillEligible&&!revalidate?.({fresh,decision,allowed})){c.status='running';c.pending=null;c.recoveryAfter=Date.now()+30000;c.history.push({type:'agent_stale_discarded'});await persist(c);return;}
    c.pending=null;c.status='running';c.unknownSince=null;c.retryCounts={};
    await issue(allowed[decision.action].command,decision.expected,fresh,'agent');
    if(allowed[decision.action].command.action==='scroll')c.pending=null;
    c.recoveryAfter=Date.now()+30000;await persist(c);
  }catch(error){c.status='waiting_for_recovery';c.error=error.message;c.recoveryAfter=Date.now()+30000;await persist(c);}
}
module.exports={contracts,recover,signature};
