// Require the specific pass name and a claim cue; never click generic shop offers.
function detect(o){
 const labels=o.targets.map(t=>t.label),text=labels.join('\n');
 return /列车补给凭证|列车补给|月卡奖励/.test(text)&&/今日|剩余|领取|获得/.test(text)&&!/购买|续费|立即开通/.test(text);
}
async function step(adapter,o,io){
 const c=adapter.monthlyState||={stage:'idle',startedAt:Date.now(),attempts:0};
 if(c.stage==='done')return false;
 const monthly=detect(o),reward=o.targets.some(t=>/^(获得物品|获得奖励|领取成功)$/.test(t.label));
 if(!monthly&&c.stage==='idle')return false;
 if(monthly&&c.stage==='idle')c.startedAt=Date.now();
 if(Date.now()-c.startedAt>60000)throw Error('MONTHLY_REWARD_UNCONFIRMED');
 if(o.screens?.[0]?.name==='world'&&!monthly){c.stage='done';c.completedAt=Date.now();return false;}
 if(c.stage==='idle'&&monthly){
  c.stage='claim_sent';c.startedAt=Date.now();c.evidence=o.screenshot;
  // One double click only; subsequent iterations reconcile the resulting screen.
  await adapter.page.bringToFront();await adapter.page.mouse.dblclick(o.size.width*.5,o.size.height*.65,{delay:180});
  await adapter.wait(350);adapter.nextTaskObservation=null;return true;
 }
 if(c.stage==='claim_sent'&&(reward||monthly&&Date.now()-c.startedAt>1500)){
  if(c.attempts>=2)throw Error('MONTHLY_REWARD_UNCONFIRMED');
  c.attempts++;c.stage='dismiss_sent';c.dismissAt=Date.now();
  await io.handle(adapter,{action:'click',x:o.size.width*.5,y:o.size.height*.9,observationId:o.id,reason:'monthly-dismiss'});return true;
 }
 if(c.stage==='dismiss_sent'&&Date.now()-c.dismissAt>4000&&monthly)c.stage='claim_sent';
 return true;
}
module.exports={detect,step};
