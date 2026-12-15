// Require the specific pass name and a claim cue; never click generic shop offers.
function detect(o){
 const labels=o.targets.map(t=>t.label),text=labels.join('\n');
 return /列车补给凭证|列车补给|月卡奖励/.test(text)&&/今日|剩余|领取|获得/.test(text)&&!/购买|续费|立即开通/.test(text);
}
function claimPanel(o){
 if(!detect(o))return null;
 const title=o.targets.find(t=>/^(列车补给凭证|列车补给|月卡奖励)$/.test(t.label));
 const cue=o.targets.find(t=>/^(点击领取今日补给|今日领取)$/.test(t.label));
 if(!title||!cue)return null;
 const phase=o.targets.some(t=>/^(?:90\s*)?星琼$/.test(t.label))?'revealed':'badge';
 return {title,cue,phase};
}
function claimTarget(o,phase,panel=claimPanel(o)){
 if(!panel||panel.phase!==phase)return null;
 const {width,height}=o.size;
 if(phase==='badge')return {x:width*.5,y:height*.65};
 const {source,x,y}=panel.cue;
 return source==='ocr'&&Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&y>=0&&x<width&&y<height?{x,y}:null;
}
async function step(adapter,o,io,screen=o.screens?.[0]?.name){
 const monthly=screen==='monthly'&&detect(o);
 let c=adapter.monthlyState;
 if(monthly&&(!c||c.stage==='done')){
  c=adapter.monthlyState={stage:'active',startedAt:Date.now(),claimAttempts:0,dismissAttempts:0,retryAfter:0};
 }
 if(!c||c.stage==='done')return false;
 const usable=o.quality?.usable!==false&&o.viewportStable!==false;
 if(usable&&['world','phone_menu','commission'].includes(screen)){c.stage='done';return false;}
 const reward=(!screen||screen==='reward')&&(c.claimAttempts>0||c.revealAttempts>0)&&require('./reward-popup.cjs').closeCommand(o);
 if(!monthly&&!reward)return false;
 if(Date.now()-c.startedAt>=60000)throw Error('MONTHLY_REWARD_UNCONFIRMED');
 if(!usable)return true;
 let command,attempts='dismissAttempts';
 if(monthly){
  const panel=claimPanel(o);
  if(!panel||c.dismissAttempts)return true;
  const {phase,title,cue}=panel;
  if(phase==='revealed')c.revealed=true;
  // A later OCR miss must not send a badge click into the revealed panel.
  if(c.revealed&&phase==='badge')return true;
  const target=claimTarget(o,phase,panel);
  if(!target)return true;
  attempts=phase==='revealed'?'revealAttempts':'claimAttempts';
  command={action:'click',...target,monthlyPhase:phase,requiredLabels:[title.label,cue.label],requireScreen:'monthly',
   reason:phase==='revealed'?'monthly-confirm-reveal':'monthly-claim'};
 }else{
  command={...(reward.rewardDismiss?reward:{action:'click',x:o.size.width*.5,y:o.size.height*.9,requiredLabels:reward.requiredLabels,rewardDismiss:true}),
   requireScreen:'reward',reason:'monthly-dismiss'};
 }
 c[attempts]??=0;
 if(c[attempts]>0&&Date.now()<c.retryAfter)return true;
 if(c[attempts]>=2)throw Error('MONTHLY_REWARD_UNCONFIRMED');
 c[attempts]++;
 try{await io.handle(adapter,{...command,observationId:o.id});}
 catch(e){
  if(!['ACTION_PRECONDITION_CHANGED','STALE_OBSERVATION','VIEWPORT_CHANGED'].includes(e.message))throw e;
  c[attempts]--;
 }
 finally{c.retryAfter=Date.now()+5000;}
 return true;
}
module.exports={detect,step,claimTarget};
