const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const dir=path.join(require('./data-root.cjs'),'artifacts/activity');
const popup=require('./reward-popup.cjs');
function create(){return {runId:randomUUID(),task:'activity',status:'running',pending:null,history:[],rewardConfirmed:false};}
async function save(c){await fs.mkdir(path.join(dir,'runs',c.runId),{recursive:true});for(const p of [path.join(dir,'context.json'),path.join(dir,'runs',c.runId,'context.json')]){await fs.writeFile(p+'.tmp',JSON.stringify(c,null,2));await fs.rename(p+'.tmp',p);}}
async function initialize(){const c=create();await save(c);return c;}
function facts(o){
 const has=s=>o.targets.some(t=>t.label===s),s=Math.min(o.size.width/1440,o.size.height/810),left=(o.size.width-1440*s)/2,top=(o.size.height-810*s)/2;
 const value=o.targets.find(t=>/^\d+$/.test(t.label)&&Math.abs(t.x-(left+257*s))<25*s&&Math.abs(t.y-(top+270*s))<20*s);
 const claims=o.targets.filter(t=>t.label==='领取'&&t.y>top+500*s).sort((a,b)=>a.x-b.x);
 const cardKey=o.targets.filter(t=>t.x>left+200*s&&t.x<left+425*s&&t.y>top+350*s&&t.y<top+450*s).map(t=>t.label).join('|');
 return {screen:has('获得物品')?'reward':has('每日实训')?'activity':has('星际和平指南')?'guide':o.targets.some(t=>/之径[·・]侵蚀隧洞$/.test(t.label))&&has('挑战')?'details':has('队伍')&&has('开始挑战')?'team':has('委托')&&has('好友')?'menu':o.screens?.[0]?.name||'unknown',value:value?Number(value.label):null,cardKey,claim:claims[0],s,left,top};
}
async function tick(adapter,io,storage){
 const c=storage?await storage.load():JSON.parse(await fs.readFile(path.join(dir,'context.json'),'utf8')),persist=storage?.save||save;
 if(c.status==='needs_attention'&&c.error==='ACTIVITY_ACTION_UNCONFIRMED'){c.status='running';delete c.error;}
 if(c.status!=='running')return {context:c};
 const o=await io.observe(adapter),f=facts(o);c.phase=f.screen;c.screenshot=o.screenshot;
 if(!require('./runtime-guard.cjs').check(c,o,f.screen)){await persist(c);return {context:c,observation:o};}
 if(o.quality?.usable===false){await persist(c);return {context:c,observation:o};}
 async function act(command,kind){c.pending={kind,screen:f.screen,at:Date.now(),value:f.value,cardKey:f.cardKey};c.history.push({type:'issued',...c.pending,screenshot:o.screenshot});await persist(c);await io.handle(adapter,{...command,observationId:o.id,reason:'activity:'+kind});}
 if(c.pending){
  const p=c.pending;
  if(p.kind==='gift'&&f.screen==='reward'){c.rewardConfirmed=true;c.rewardEvidence=o.screenshot;c.pending=null;}
  else if(p.kind==='gift'&&f.screen==='activity'&&c.rewardConfirmed&&f.value!==null&&o.relicVision?.activityGifts?.length===5&&o.relicVision.activityGifts.every(g=>!g.claimable)){c.pending=null;delete c.stability;}
  else if(p.kind==='card'&&f.screen==='activity'&&((f.value!==null&&p.value!==null&&f.value>p.value)||(p.cardKey&&f.cardKey&&p.cardKey!==f.cardKey)))c.pending=null;
  else if(p.screen!==f.screen&&p.kind!=='gift'&&p.kind!=='card'){c.pending=null;c.rewardCloseAttempts=0;}
  else if(p.kind==='dismiss'&&f.screen==='reward'){
   const next=popup.retry(c,o,p);
   if(next==='retry')c.pending=null;
   else {if(next==='stop'){c.status='needs_attention';c.error='REWARD_CLOSE_NOT_CONFIRMED';}await persist(c);return {context:c,observation:o};}
  }
  else {if(Date.now()-p.at>30000){c.status='needs_attention';c.error='ACTIVITY_ACTION_UNCONFIRMED';}await persist(c);return {context:c,observation:o};}
 }
 if(f.screen==='reward'&&c.rewardConfirmed){const command=popup.closeCommand(o);if(command.rewardDismiss)c.rewardCloseAttempts=(c.rewardCloseAttempts||0)+1;await act(command,'dismiss');}
 else if(f.screen==='activity'){
  if(!require('./runtime-guard.cjs').stable(c,[f.value,!!f.claim,f.cardKey,JSON.stringify(o.relicVision?.activityGifts)].join('|'))){/* wait for stable evidence */}
  else if(f.claim&&(f.value!==null||f.cardKey)){await act({action:'click',label:'领取',firstClaim:true,requiredLabels:['每日实训','领取']},'card');delete c.stability;}
  else if(f.value!==null){
   c.value=Math.min(500,f.value);
   const visible=o.relicVision?.activityGifts;
   const gift=visible?.find(g=>g.claimable&&g.value<=f.value);
   const targetValue=gift?.value||(!visible&&!c.rewardConfirmed&&f.value>=500?500:null);
   if(targetValue){
    const t=o.targets.find(t=>t.label===String(targetValue)&&t.x>f.left+400*f.s&&Math.abs(t.y-(f.top+270*f.s))<20*f.s);
    if(t)await act({action:'click',activityGift:targetValue,requiredLabels:['每日实训',String(targetValue)]},'gift');
    else {c.status='needs_attention';c.error='GIFT_ANCHOR_MISSING';}
   }else if(visible||c.rewardConfirmed){c.rewardPopupEvidence=c.rewardEvidence;c.rewardEvidence=o.screenshot;c.status=f.value>=500?'completed':'partial';}
   else {c.status='needs_attention';c.error='ACTIVITY_GIFTS_UNREADABLE';}
  }else {c.status='needs_attention';c.error='ACTIVITY_VALUE_UNREADABLE';}
 }else if(f.screen==='world')await act({action:'key',key:'F4',intent:'open_guide',requireScreen:'world'},'open_guide');
 else if(f.screen==='guide'){
  const t=o.targets.find(t=>t.label==='星际和平指南');await act({action:'click',x:t.x+151*f.s,y:t.y+120*f.s,requiredLabels:['星际和平指南']},'open_training');
 }else if(f.screen==='details')await act({action:'key',key:'Escape',requiredLabels:[o.targets.find(t=>/之径[·・]侵蚀隧洞$/.test(t.label)).label,'挑战']},'close_details');
 else if(f.screen==='team')await act({action:'key',key:'Escape',requiredLabels:['队伍','开始挑战']},'close_team');
 else if(f.screen==='menu')await act({action:'key',key:'Escape',requiredLabels:['委托','好友']},'close_menu');
 else {c.waitSince??=Date.now();if(Date.now()-c.waitSince>30000){c.status='needs_attention';c.error='ACTIVITY_UNKNOWN_SCREEN';}}
 await persist(c);return {context:c,observation:o};
}
module.exports={create,initialize,tick,facts};
