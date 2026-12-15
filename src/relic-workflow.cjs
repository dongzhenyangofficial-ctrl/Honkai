const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const directory=process.env.RELIC_STATE_DIR||path.join(require('./data-root.cjs'),'artifacts/relic'),stateFile=path.join(directory,'context.json');
const { recover } = require('./relic-recovery.cjs');
const { LOGIN_ACTIONS } = require('./login-states.cjs');
const { ACTIONS } = require('./workflow.cjs');
const guard=require('./runtime-guard.cjs');
async function save(c){
  await fs.mkdir(path.join(directory,'runs',c.runId),{recursive:true});
  for(const file of [path.join(directory,'runs',c.runId,'context.json'),stateFile]){
    await fs.writeFile(file+'.tmp',JSON.stringify(c,null,2));await fs.rename(file+'.tmp',file);
  }
}
function planBatch(n){if(!Number.isInteger(n)||n<0)throw Error('INVALID_STAMINA');return Math.min(6,Math.floor(n/40));}
function recognize(o){
  const labels=o.targets.map(t=>t.label),text=labels.join('\n'),has=s=>labels.includes(s);
  const scale=Math.min(o.size.width/1264,o.size.height/709),left=(o.size.width-1264*scale)/2,top=(o.size.height-709*scale)/2;
  // Only the top-right current/maximum Trailblaze Power field. Never the cost label or lower tooltip.
  const staminaTarget=o.targets.find(t=>/^\d+\/300[|+]*$/.test(t.label)&&t.x>left+1264*scale*.75&&t.x<left+1264*scale*.97&&t.y>top&&t.y<top+709*scale*.11);
  const count=o.targets.find(t=>/^挑战次数\d+$/.test(t.label));
  const wave=o.targets.find(t=>/\d+\/\d+$/.test(t.label)&&t.x<o.size.width*.2&&t.y<o.size.height*.1);
  let screen='unknown';
  if(['disconnected','compatibility_error','notice','agreement','login','sms_wait','code_rejected'].includes(o.screens?.[0]?.name))screen=o.screens[0].name;
  else if(labels.some(t=>/^(挑战成功|战斗胜利|挑战失败|战斗失败)$/.test(t))&&!has('星际和平指南'))screen='result';
  else if(has('开拓力补充')&&has('取消'))screen='refill';
  else if(has('战斗暂停')&&has('继续战斗'))screen='battle_pause';
  else if(labels.some(t=>/之径[·・]侵蚀隧洞$/.test(t))&&has('挑战'))screen='details';
  else if(has('队伍')&&has('开始挑战'))screen='team';
  else if(has('支援角色')&&!has('角色列表'))screen='support';
  else if(has('角色列表')&&(has('支援角色')||has('离队')||has('入队')))screen='roster';
  else if(has('星际和平指南'))screen=has('生存索引')?'guide_index':'guide';
  else if(wave)screen='battle';
  else if(o.screens?.length)screen=o.screens[0].name;
  else if(has('任务')||has('任务导航')||has('开拓任务'))screen='other_menu';
  const inventoryFull=/背包内遗器持有数量已达上限|遗器背包已满/.test(text.replace(/\s/g,''));
  return {screen,labels,text,inventoryFull,detailTitle:labels.find(t=>/之径[·・]侵蚀隧洞$/.test(t)),stamina:staminaTarget?parseInt(staminaTarget.label):null,staminaTarget,count:count?Number(count.label.slice(4)):null,countTarget:count,wave:wave?.label};
}
function newContext(epoch){return {version:3,runId:randomUUID(),createdAt:new Date().toISOString(),epoch,dungeon:'魔占之径',team:'default',mode:'drain_relic_stamina',cost:40,refill:false,status:'running',phase:'observe',pending:null,stamina:null,completedBattles:[],consumed:null,history:[],agentCalls:0,actions:0,autoState:'unknown',autoConfirmed:false,detailProof:null,unknownSince:null,scrolls:0};}
async function initialize(adapter,input={}){
  if(input.phone)adapter.setPhone(input.phone);
  let c;
  if(input.resume){
    c=JSON.parse(await fs.readFile(stateFile,'utf8'));
    if(c.version!==3){const old=c;c=newContext(adapter.epoch);c.previousRunId=old.runId;}
    c.status='running';c.unknownSince=null;c.autoState='unknown';c.autoConfirmed=false;c.autoOnFrames=0;delete c.error;
    c.retryCounts={};c.recoveryAttempts=0;c.recoveryAfter=null;
    delete c.runtime;delete c.stability;delete c.dungeonSearch;delete c.speedUnknownSince;
    if(c.pending&&!['开始挑战','enable_auto'].includes(c.pending.action))c.pending=null;
    c.history.push({type:'resume',time:Date.now()});
  }else c=newContext(adapter.epoch);
  delete c.batchLimit;
  if(input.dungeon&&!input.resume){if(!/^[\u4e00-\u9fff]{1,16}之径$/.test(input.dungeon))throw Error('INVALID_DUNGEON');c.dungeon=input.dungeon;}
  if(input.challengeLimit){if(!Number.isInteger(input.challengeLimit)||input.challengeLimit<1||input.challengeLimit>60)throw Error('INVALID_CHALLENGE_LIMIT');c.challengeLimit=input.challengeLimit;}
  await save(c);return c;
}
async function tick(adapter,io,storage){
  const persist=storage?.save||save,c=storage?await storage.load():JSON.parse(await fs.readFile(stateFile,'utf8'));
  const o=await io.observe(adapter),f=recognize(o);
  // Log what this frame proves, including early quality/timeout returns.
  c.autoState=f.screen==='battle'&&o.quality?.usable!==false&&['on','off'].includes(o.relicVision?.auto)?o.relicVision.auto:'unknown';
  c.autoConfirmed=c.autoState==='on';
  if(['paused','blocked','timed_out'].includes(c.status))return {context:c,observation:o};
  if(f.inventoryFull&&o.quality?.usable!==false&&o.viewportStable!==false){
    c.status='blocked';c.phase='inventory_full';c.error='RELIC_INVENTORY_FULL';
    c.blockedEvidence=o.screenshot;c.latestObservation=o.screenshot;
    c.history.push({type:'inventory_full',at:Date.now(),observation:o.screenshot,rejectedPending:c.pending});
    c.pending=null;c.detailProof=null;delete c.support;
    await persist(c);return {context:c,observation:o};
  }
  const live=require('./live-relic-settings.cjs');
  live.apply(c,await (io.settings?io.settings():live.read()),f.screen);
  // A long, recognized battle is not time spent navigating without progress.
  if(c.lastScreen==='battle'&&f.screen!=='battle'&&c.runtime)c.runtime.lastProgressAt=Date.now();
  if(!guard.check(c,o,f.screen,Date.now(),{noProgress:f.screen==='battle'?guard.limits.noProgress:3*60e3})){await persist(c);return {context:c,observation:o};}
  // Only continuous battle evidence belongs to this recognition timeout.
  if(f.screen!=='battle'){delete c.speedUnknownSince;c.speedConfirmed=false;}
  if(!['battle','unknown','loading'].includes(f.screen)){
    delete c.speedDeferred;delete c.speedRetryAfter;delete c.speedAdjusting;delete c.speedAdjustmentAttempts;
  }
  if(o.quality?.usable===false){c.status='waiting_for_evidence';c.phase='quality_wait';await persist(c);return {context:c,observation:o};}
  if(o.simulation===false&&['details','result','guide_index'].includes(f.screen)&&!guard.stable(c,[f.screen,f.stamina,f.count,f.labels.includes('退出关卡')].join('|'))){c.status='running';await persist(c);return {context:c,observation:o};}
  if(c.epoch!==o.epoch){c.history.push({type:'session_changed'});c.epoch=o.epoch;c.pending=null;c.detailProof=null;delete c.support;delete c.dungeonSearch;}
  c.latestObservation=o.screenshot;c.lastScreen=f.screen;c.phase=f.screen;c.autoConfirmed=false;
  if(!['result','unknown','loading'].includes(f.screen))c.activeSettlement=null;
  c.currentStamina=f.stamina;
  c.currentStaminaEvidence=f.staminaTarget?{label:f.staminaTarget.label,x:f.staminaTarget.x,y:f.staminaTarget.y,observationId:o.id,observedAt:o.observedAt,screenshot:o.screenshot}:null;
  if(c.pending&&c.pending.screen!==f.screen&&!['unknown','loading','queue'].includes(f.screen)){
    c.history.push({type:'screen_changed',from:c.pending.screen,to:f.screen,action:c.pending.action});c.pending=null;
    c.retryCounts={};c.recoveryAttempts=0;c.recoveryAfter=null;
  }
  if(!['team','details','roster','support','unknown','loading'].includes(f.screen))c.detailProof=null;
  const route=reason=>recover({adapter,io,c,o,f,persist,issue,reason,agent:io.agent,directory});
  const issue=async(command,expected,observed=o,source='rule')=>{
    const action=command.intent||(command.requireAutoOff?'enable_auto':command.label||command.action);
    if(source==='rule'&&c.disabledRules?.includes(action))return route('disabled_rule:'+action);
    const retryKey=f.screen+':'+action;c.retryCounts||={};
    if(source==='rule'&&command.action!=='scroll'&&(c.retryCounts[retryKey]||0)>=3){await route('no_progress:'+action);return false;}
    c.retryCounts[retryKey]=(c.retryCounts[retryKey]||0)+1;
    c.pending={action,screen:f.screen,at:Date.now(),expected};c.actions++;
    c.history.push({type:'issued',...c.pending,source,observation:observed.screenshot});await persist(c);
    try {
      if(command.action==='reconnect_stream'){
        c.streamReconnects=(c.streamReconnects||0)+1;await persist(c);
      }
      await io.handle(adapter,{...command,deadline:c.runtime.startedAt+guard.limits.total,observationId:observed.id,reason:'relic-'+source+':'+f.screen});
      // The executor includes prechecks and post-input OCR. Their latency is
      // not time spent waiting for the next frame to acknowledge this action.
      if(c.pending)c.pending.at=Date.now();
      if(command.action==='reconnect_stream'){
        c.pending=null;c.unknownSince=null;c.detailProof=null;delete c.dungeonSearch;
        c.retryCounts={};c.history.push({type:'stream_reconnected',verified:false,at:Date.now()});
      }
    }
    catch(error){
      if(!['ACTION_PRECONDITION_CHANGED','AUTO_OFF_PRECONDITION_CHANGED','SPEED_OFF_PRECONDITION_CHANGED','AUTO_ON_PRECONDITION_CHANGED','VIEWPORT_CHANGED','STALE_OBSERVATION','TARGET_MISSING'].includes(error.message))throw error;
      c.history.push({type:'discarded_before_input',reason:error.message});c.pending=null;c.retryCounts[retryKey]=Math.max(0,c.retryCounts[retryKey]-1);await persist(c);return false;
    }
  };
  const click=(label,extra={})=>issue({action:'click',label,requiredLabels:[label],...extra});
  const key=key=>issue({action:'key',key});
  if(c.pending?.action==='support_step'&& (o.simulation!==false||Date.now()-c.pending.at>1500))c.pending=null;
  if(c.pending?.action==='submit_code'&&f.screen==='code_rejected'&&!o.facts?.codeAvailable)c.pending=null;
  // An unacknowledged start is not permission to click it again. Leave the
  // positively recognized team screen, then obtain a new dungeon/count/power
  // proof through the normal details path. Bound this across screen changes.
  if(c.pending?.action==='开始挑战'&&f.screen==='team'&&Date.now()-c.pending.at>30000){
    if((c.startReconciliations||0)>=2){
      c.status='needs_attention';c.error='START_CHALLENGE_NOT_ACCEPTED';
      await persist(c);return {context:c,observation:o};
    }
    const pending={...c.pending};
    if(await issue({action:'key',key:'Escape',intent:'recheck_start',requiredLabels:['队伍','开始挑战']},'details')!==false){
      c.startReconciliations=(c.startReconciliations||0)+1;
      c.history.push({type:'start_reconciliation',pending,observation:o.screenshot,verified:false});
      c.detailProof=null;delete c.support;
    }else c.pending=pending;
    await persist(c);return {context:c,observation:o};
  }
  if(c.pending){
    // An unresolved speed toggle must not hold AUTO OFF for the 90-second
    // generic action timeout. Abandon speed adjustment, never replay it blind.
    if(['enable_speed','disable_auto'].includes(c.pending.action)&&f.screen==='battle'&&o.relicVision?.speed==='unknown'&&['on','off'].includes(o.relicVision?.auto)&&Date.now()-c.pending.at>5000){
      c.history.push({type:'speed_deferred',action:c.pending.action,observation:o.screenshot});c.pending=null;c.speedDeferred=true;
      c.speedAdjusting=false;c.speedRetryAfter=Date.now()+10000;
    }
  }
  if(c.pending){
    if(c.pending.screen===f.screen&&['recheck_start','support_confirm','support_open','support_exit','exit_result','drag','挑战','侵蚀隧洞','key','enter_dungeon','open_survival','open_guide','close_menu','open_cavern','click'].includes(c.pending.action)&&Date.now()-c.pending.at>5000){
      c.history.push({type:'reobserve_control',action:c.pending.action,observation:o.screenshot});c.pending=null;
    }
  }
  if(c.pending){
    // Setting auto ON is reconciled from its current visual state, including manual toggles.
    // Rechecking OFF immediately before input makes this different from replaying a toggle.
    if(c.pending.action==='disable_auto'&&f.screen==='battle'&&o.relicVision?.auto==='on'&&Date.now()-c.pending.at>5000)c.pending=null;
    if(c.pending?.action==='enable_speed'&&f.screen==='battle'&&o.relicVision?.speed==='off'&&Date.now()-c.pending.at>5000)c.pending=null;
    if(c.pending?.action==='enable_auto'&&f.screen==='battle'&&o.relicVision?.auto==='off'&&Date.now()-c.pending.at>5000){
      c.history.push({type:'auto_still_off',observation:o.screenshot});c.pending=null;
    }
  }
  if(c.pending){
    const verified=c.pending.action==='disable_auto'&&o.relicVision?.auto==='off'||c.pending.action==='enable_speed'&&o.relicVision?.speed==='on'||c.pending.action==='drag'&&f.count===c.pending.expected||c.pending.action==='enable_auto'&&o.relicVision?.auto==='on'||c.pending.action==='侵蚀隧洞'&&f.labels.some(t=>/之径$/.test(t));
    if(verified){c.pending=null;c.retryCounts={};}
    else if(c.pending.screen===f.screen){
      if(Date.now()-c.pending.at>90000)await route('ACTION_EFFECT_UNVERIFIED');
      await persist(c);return {context:c,observation:o};
    }
  }
  c.status='running';
  const s=Math.min(o.size.width/1264,o.size.height/709);
  if(f.screen==='details'&&f.detailTitle?.split(/[·・]/)[0]!==c.dungeon){c.detailProof=null;await key('Escape');}
  else if(f.screen==='details'){
    c.unknownSince=null;
    if(f.stamina===null||f.count===null){
      c.evidenceSince??=Date.now();c.status='waiting_for_evidence';c.waitReason='DETAILS_EVIDENCE_INCOMPLETE';
    }
    else {
      c.evidenceSince=null;delete c.waitReason;
      c.stamina=f.stamina;c.staminaObservedAt=o.observedAt;c.staminaEvidence=o.screenshot;c.batch=require('./relic-budget.cjs').budget(c,f.stamina);
      if(!c.batch){c.status='completed';c.completionReason=c.challengeLimit?'observed_stamina_below_target_threshold':'observed_stamina_below_40';c.completionEvidence=o.screenshot;}
      else if(f.count!==c.batch){
        const t=f.countTarget;
        // Track centers are 968..1239 at the calibrated 1440x709 viewport.
        // The right-hand "6" label is outside the track, not its endpoint.
        await issue({action:'drag',from:{x:t.x-140*s+(f.count-1)*54.2*s,y:t.y+15*s},to:{x:t.x-140*s+(c.batch-1)*54.2*s,y:t.y+15*s},requiredLabels:[f.detailTitle,t.label]},c.batch);
      }else if(f.labels.some(t=>new RegExp('[×x]'+c.batch*40+'$').test(t))){
        delete c.support;c.detailProof={epoch:o.epoch,batch:c.batch,stamina:f.stamina,at:Date.now(),screenshot:o.screenshot};await click('挑战',{requiredLabels:[f.detailTitle,'挑战']});
      }else await route('BATCH_COST_UNVERIFIED');
    }
  }else if(f.screen==='team'){
    if(c.support?.phase==='confirming'){c.support.phase='done';c.support.confirmedAt=Date.now();}
    if(c.detailProof&&c.detailProof.epoch===o.epoch&&Date.now()-Math.max(c.detailProof.at,c.support?.confirmedAt||0)<120000){c.teamEvidence=o.screenshot;
      if(c.support?.phase==='done')await click('开始挑战',{requiredLabels:['队伍','开始挑战']});
      else if(f.labels.includes('支援'))await click('支援',{intent:'support_open'});
      else await route('SUPPORT_BUTTON_NOT_VISIBLE');}
    else await key('Escape');
  }else if(['roster','support'].includes(f.screen)&&c.detailProof){
    const before=c.support?{...c.support}:undefined;
    const command=require('./relic-support.cjs').next(c,o);
    if(command&&await issue(command)===false)c.support=before;
  }else if(f.screen==='battle'){
    c.wave=f.wave;c.battleEvidence=o.screenshot;c.unknownSince=null;
    // Deferral means wait for evidence, not disable speed correction forever.
    // Every resulting toggle still receives an independent fresh-frame check.
    if(['on','off'].includes(o.relicVision?.speed)&&Date.now()>=(c.speedRetryAfter||0)&&(c.speedAdjustmentAttempts||0)<3)delete c.speedDeferred;
    if(o.relicVision?.speed==='on'){delete c.speedDeferred;c.speedAdjusting=false;}
    if(o.relicVision?.speed==='off'&&!c.speedAdjusting&&(c.speedAdjustmentAttempts||0)>=3)c.speedDeferred=true;
    if(!['on','off'].includes(o.relicVision?.speed)||c.speedDeferred){
      c.speedConfirmed=o.relicVision?.speed==='on';
      if(['on','off'].includes(o.relicVision?.auto))c.speedDeferred=true;
      if(!['on','off'].includes(o.relicVision?.speed)||!['on','off'].includes(o.relicVision?.auto))c.speedUnknownSince??=Date.now();
      else delete c.speedUnknownSince;
      // Speed is an optimization. Never strand a positively recognized manual
      // battle waiting for a speed template; the executor rechecks AUTO OFF.
      if(o.relicVision?.auto==='off'){
        c.autoOnFrames=0;await issue({action:'click',...o.relicVision.autoTarget,requireAutoOff:true});
      }else if(o.relicVision?.auto==='on'){
        c.autoConfirmed=true;c.autoEvidence=o.screenshot;c.autoOnFrames=(c.autoOnFrames||0)+1;c.status=c.autoOnFrames>=2?'auto_ready':'running';
      }else {
        c.autoOnFrames=0;
        if(Date.now()-c.speedUnknownSince>30000)await route('SPEED_STATE_UNRECOGNIZED');
      }
      await persist(c);return {context:c,observation:o};
    }else {delete c.speedUnknownSince;if(c.error==='SPEED_STATE_UNRECOGNIZED')delete c.error;}
    c.speedConfirmed=o.relicVision?.speed==='on';
    if(!c.speedConfirmed){
      c.autoOnFrames=0;c.status='running';
      if(o.relicVision?.speed==='off'&&['on','off'].includes(o.relicVision?.auto)){
        if(!c.speedAdjusting){c.speedAdjustmentAttempts=(c.speedAdjustmentAttempts||0)+1;c.speedAdjusting=true;}
        if(o.relicVision.auto==='on')await issue({action:'click',...o.relicVision.autoTarget,requireAutoOn:true,intent:'disable_auto'});
        else await issue({action:'click',...o.relicVision.speedTarget,requireSpeedOff:true,intent:'enable_speed'});
      }
    }
    else if(o.relicVision?.auto==='on'){c.autoConfirmed=true;c.autoEvidence=o.screenshot;c.autoOnFrames=(c.autoOnFrames||0)+1;c.status=c.autoOnFrames>=2?'auto_ready':'running';}
    else {c.autoOnFrames=0;if(o.relicVision?.auto==='off'){
      c.autoOffEvidence=o.screenshot;await issue({action:'click',...o.relicVision.autoTarget,requireAutoOff:true});
    }}
  }else if(f.screen==='battle_pause')await click('继续战斗');
  else if(f.screen==='refill')await click('取消');
  else if(f.screen==='result'){
    c.resultEvidence=o.screenshot;c.detailProof=null;
    if(f.stamina!==null){c.stamina=f.stamina;c.staminaObservedAt=o.observedAt;}
    const title=f.labels.find(t=>/^(挑战成功|战斗胜利|挑战失败|战斗失败)$/.test(t));
    if(!c.activeSettlement){
      c.activeSettlement={id:randomUUID(),title,observedAt:o.observedAt,screenshot:o.screenshot,stamina:f.stamina,lastBatchLabel:f.labels.find(t=>/^上轮挑战波次/.test(t))||null};
      c.settlements||=[];c.settlements.push(c.activeSettlement);
      // The repeat button's price is not proof of the cost of the completed fight.
      // Preserve observed results without inferring completed batch size or debits.
      await persist(c);
    }
    if(f.labels.includes('退出关卡'))await issue({action:'click',label:'退出关卡',intent:'exit_result',requiredLabels:[title,'退出关卡']},'world');
    else {c.resultWaitSince??=Date.now();if(Date.now()-c.resultWaitSince>30000)await route('RESULT_EXIT_NOT_VISIBLE');}
  }
  else if(f.screen==='world'){c.autoOnFrames=0;c.scrolls=0;delete c.dungeonSearch;await issue({action:'key',key:'F4',intent:'open_guide',requireScreen:'world'},'guide');}
  else if(f.screen==='guide'){
    const t=o.targets.find(t=>t.label==='星际和平指南');
    await issue({action:'click',x:t.x+211.5*s,y:t.y+105.5*s,intent:'open_survival',requiredLabels:['星际和平指南']});
  }else if(f.screen==='guide_index'){
    if(f.stamina!==null){c.stamina=f.stamina;c.staminaObservedAt=o.observedAt;}
    if(f.stamina!==null&&require('./relic-budget.cjs').budget(c,f.stamina)===0){c.status='completed';c.completionReason=c.challengeLimit?'observed_stamina_below_target_threshold':'observed_stamina_below_40';c.completionEvidence=o.screenshot;}
    else {
      const target=o.targets.find(t=>t.label===c.dungeon),enter=target&&o.targets.find(t=>t.label==='进入'&&Math.abs(t.y-target.y)<o.size.height*.04&&t.x>target.x);
      if(enter)await issue({action:'click',label:'进入',rowLabel:c.dungeon,intent:'enter_dungeon',requiredLabels:['生存索引',c.dungeon]},'details');
      else if(!f.labels.some(t=>/之径$/.test(t))&&f.labels.includes('侵蚀隧洞'))await click('侵蚀隧洞');
      else {
        const search=require('./dungeon-search.cjs').next(c,o);
        if(search.reason)await route(search.reason);
        else if(search.command){await issue(search.command);c.pending=null;}
      }
    }
  }else if(['other_menu','roster','support'].includes(f.screen))await key('Escape');
  else if(LOGIN_ACTIONS[f.screen]){
    c.auth||={smsRequested:false,codeAttempts:0};
    const action=LOGIN_ACTIONS[f.screen];
    if(action==='request_sms'&&(!o.facts?.phoneAvailable||c.auth.smsRequested)){
      c.status='needs_input';c.inputReason=c.auth.smsRequested?'verification_code':'phone_required';
    }else if(action==='submit_code'&&!o.facts?.codeAvailable){c.status='needs_input';c.inputReason=f.screen==='code_rejected'?'code_rejected':'verification_code';}
    else {
      delete c.inputReason;
      if(action==='request_sms')c.auth.smsRequested=true;
      if(action==='submit_code')c.auth.codeAttempts++;
      await issue({action:'login_action',loginAction:action,intent:action},ACTIONS[action].expected);
    }
  }
  else if(['loading','queue'].includes(f.screen))c.unknownSince=null;
  else {c.unknownSince??=Date.now();if(Date.now()-c.unknownSince>30000)await route('UNRECOGNIZED_SCREEN');}
  if(f.screen!=='battle')c.autoOnFrames=0;
  c.history=c.history.slice(-150);await persist(c);return {context:c,observation:o};
}
async function pause(){const c=JSON.parse(await fs.readFile(stateFile,'utf8'));c.status='paused';await save(c);return c;}
async function configure(){throw Error('USE_STAMINA_BASED_BATCHING');}
async function input(adapter,value){
  const c=JSON.parse(await fs.readFile(stateFile,'utf8'));
  if(c.status!=='needs_input')throw Error('NOT_WAITING_FOR_LOGIN_INPUT');
  if(value.code&&['verification_code','code_rejected'].includes(c.inputReason))adapter.setCode(value.code);
  else if(value.phone&&c.inputReason==='phone_required')adapter.setPhone(value.phone);
  else throw Error('UNEXPECTED_LOGIN_INPUT');
  return {accepted:true,runId:c.runId};
}
module.exports={tick,initialize,pause,configure,planBatch,recognize,newContext,input};
