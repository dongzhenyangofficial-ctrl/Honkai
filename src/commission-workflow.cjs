const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const dir=path.join(require('./data-root.cjs'),'artifacts/commission');
const guard=require('./runtime-guard.cjs');
const popup=require('./reward-popup.cjs');
const monthly=require('./monthly.cjs');
const clone=x=>JSON.parse(JSON.stringify(x));
function unclaimed(o){return o.targets.some(t=>/^已进行[：:]\s*([1-9]\d*)\/30小时$/.test(t.label))&&o.targets.some(t=>t.label==='领取奖励');}
function create(){return {runId:randomUUID(),task:'commission',status:'running',claimSubmitted:false,claimVerified:false,exiting:false,pending:null,history:[]};}
async function save(c){await fs.mkdir(path.join(dir,'runs',c.runId),{recursive:true});for(const p of [path.join(dir,'context.json'),path.join(dir,'runs',c.runId,'context.json')]){await fs.writeFile(p+'.tmp',JSON.stringify(c,null,2));await fs.rename(p+'.tmp',p);}}
function resumeContext(c){
 c.status='running';c.pending=null;c.waitSince=null;
 for(const key of ['runtime','stability','error','failure','keyRetries','worldClickRetries','navigationRetries','claimRetryEvidence','rewardCloseAttempts'])delete c[key];
 return c;
}
async function initialize(resume){const c=resumeContext(resume?JSON.parse(await fs.readFile(path.join(dir,'context.json'),'utf8')):create());await save(c);return c;}
function recognize(o){
 const labels=o.targets.map(t=>t.label),has=s=>labels.includes(s);
 if(['disconnected','login','sms_wait','notice','agreement','compatibility_error','monthly'].includes(o.screens?.[0]?.name))return o.screens[0].name;
 if(labels.some(s=>['获得物品','获得奖励','领取成功'].includes(s)))return 'reward';
 if(has('委托')&&has('变更委托')&&labels.some(s=>s.startsWith('委托奖励')))return 'commission';
 if(has('委托')&&has('好友')&&has('商店'))return 'phone_menu';
 if(labels.some(s=>['获得物品','获得奖励','领取成功'].includes(s)))return 'reward';
 return o.screens?.[0]?.name||'unknown';
}
async function tick(adapter,io,storage){
 const c=storage?await storage.load():JSON.parse(await fs.readFile(path.join(dir,'context.json'),'utf8')),persist=storage?.save||save;
 if(c.status!=='running')return {context:c};
 const o=await io.observe(adapter),screen=recognize(o),labels=o.targets.map(t=>t.label);c.phase=screen;c.screenshot=o.screenshot;
 if(!guard.check(c,o,screen)){await persist(c);return {context:c,observation:o};}
 if(o.quality?.usable===false){c.phase='quality_wait';await persist(c);return {context:c,observation:o};}
 // A login reward can arrive after the first world frame. Keep it separate from commission receipts.
 if(await monthly.step(adapter,o,io,screen)){c.phase='monthly';c.waitSince=null;await persist(c);return {context:c,observation:o};}
 if(o.simulation===false&&['commission','reward'].includes(screen)&&!guard.stable(c,[screen,labels.includes('领取奖励')].join('|'))){await persist(c);return {context:c,observation:o};}
 async function act(command){c.pending={screen,at:Date.now(),command};c.history.push({type:'issued',screen,command,screenshot:o.screenshot});await persist(c);const receipt=await io.handle(adapter,{...command,observationId:o.id,reason:'commission:'+screen});if(command.label==='领取奖励'){c.claimReceipt=receipt||null;c.claimState='awaiting_confirmation';await persist(c);}}
 if(c.claimSubmitted&&!c.claimVerified&&screen==='commission'&&!labels.includes('领取奖励')&&labels.some(s=>s.includes('委托正在进行中'))&&labels.includes('已进行：0/30小时')){c.claimVerified=true;c.claimState='confirmed';c.rewardEvidence=o.screenshot;c.exiting=true;c.pending=null;}
 if(c.claimSubmitted&&!c.claimVerified&&screen==='commission'){
  const last=c.claimAttemptAt??c.pending?.at??c.waitSince??Date.now();c.claimAttemptAt=last;
  if(Date.now()-last>=30000){
   if((c.claimAttempts||1)>=3){c.status='needs_attention';c.error='CLAIM_RETRY_EXHAUSTED';await persist(c);return {context:c,observation:o};}
   // Require two post-timeout observations of accumulated, still-unclaimed rewards.
   if(unclaimed(o)){
    c.claimRetryEvidence??={at:Date.now(),id:o.id};
    if(Date.now()-c.claimRetryEvidence.at>=1000&&o.id!==c.claimRetryEvidence.id){c.pending=null;c.claimAttempts=(c.claimAttempts||1)+1;c.claimAttemptAt=Date.now();c.claimState='submitting';c.claimRetryEvidence=null;await act({action:'click',label:'领取奖励',requiredLabels:['委托','变更委托','领取奖励',o.targets.find(t=>/^已进行[：:]/.test(t.label)).label]});}
    await persist(c);return {context:c,observation:o};
   }
   c.claimRetryEvidence=null;
  }
 }else c.claimRetryEvidence=null;
 if(c.pending){
  if(c.pending.screen!==screen){c.pending=null;c.rewardCloseAttempts=0;c.navigationRetries=0;}
  else if(screen==='reward'){
   const next=popup.retry(c,o,c.pending);
   if(next==='retry')c.pending=null;
   else {if(next==='stop'){c.status='needs_attention';c.error='REWARD_CLOSE_NOT_CONFIRMED';}await persist(c);return {context:c,observation:o};}
  }
  else if(['world','phone_menu'].includes(screen)||c.pending.command.action==='key'){
   if(Date.now()-c.pending.at<5000){await persist(c);return {context:c,observation:o};}
   if((c.navigationRetries||0)>=2){c.status='needs_attention';c.error='MENU_TRANSITION_NOT_CONFIRMED';await persist(c);return {context:c,observation:o};}
   c.navigationRetries=(c.navigationRetries||0)+1;c.pending=null;
  }
  else if(Date.now()-c.pending.at<90000){await persist(c);return {context:c,observation:o};}
  else {c.status='needs_attention';c.error='ACTION_NOT_CONFIRMED';await persist(c);return {context:c,observation:o};}
 }
 if(screen==='reward'&&c.claimSubmitted){c.claimVerified=true;c.claimState='confirmed';c.exiting=true;c.rewardEvidence=o.screenshot;const command=popup.closeCommand(o);if(command.rewardDismiss)c.rewardCloseAttempts=(c.rewardCloseAttempts||0)+1;await act(command);}
 else if(screen==='commission'){
  if(c.exiting){c.postClaimEvidence=o.screenshot;await act({action:'key',key:'Escape',requiredLabels:['委托','变更委托']});}
  else if(!c.claimSubmitted&&labels.includes('领取奖励')){c.claimSubmitted=true;c.claimState='submitting';c.claimAttempts=1;c.claimAttemptAt=Date.now();await act({action:'click',label:'领取奖励',requiredLabels:['委托','变更委托','领取奖励']});}
  else if(c.claimSubmitted){c.waitSince??=Date.now();if(Date.now()-c.waitSince>30000){c.status='needs_attention';c.error='CLAIM_SUCCESS_NOT_CONFIRMED';}}
  else if(labels.some(s=>s.includes('委托正在进行中'))&&labels.some(s=>s.includes('已进行：0/30小时'))){c.noRewardsAvailable=true;c.exiting=true;c.emptyEvidence=o.screenshot;await act({action:'key',key:'Escape',requiredLabels:['委托','变更委托',labels.find(s=>s.includes('已进行：0/30小时'))]});}
  else {c.status='needs_attention';c.error='NO_CLAIM_BUTTON';}
 }
 else if(screen==='phone_menu')await act(c.exiting?{action:'key',key:'Escape',requiredLabels:['委托','好友']}:{action:'click',label:'委托',requiredLabels:['委托','好友','商店']});
 else if(screen==='world'){
  if(c.exiting&&(c.claimVerified||c.noRewardsAvailable))c.status='completed';
  else await act({action:'key',key:'Escape',requireScreen:'world',intent:'open_phone'});
 }else if(require('./login-states.cjs').LOGIN_ACTIONS[screen]){
  const action=require('./login-states.cjs').LOGIN_ACTIONS[screen];
  if(['request_sms','submit_code'].includes(action)){c.status='needs_attention';c.error='LOGIN_INPUT_REQUIRED';}
  else await act({action:'login_action',loginAction:action});
 }else if(['loading','queue'].includes(screen)){c.waitSince=null;}
 else {c.waitSince??=Date.now();if(Date.now()-c.waitSince>90000){c.status='needs_attention';c.error='UNRECOGNIZED_COMMISSION_STATE';}}
 await persist(c);return {context:c,observation:o};
}
module.exports={create,initialize,tick,recognize,resumeContext};
