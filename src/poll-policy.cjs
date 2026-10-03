function delay(c={}){
 if(c.status==='needs_input'||c.phase==='queue')return 3000;
 if(c.phase==='battle'&&c.autoConfirmed)return 1000;
 if(['loading','unknown','quality_wait'].includes(c.phase)||c.status==='waiting_for_recovery')return 1000;
 return 50;
}
function take(adapter,now=Date.now()){
 const o=adapter.nextTaskObservation;delete adapter.nextTaskObservation;
 return o&&o.id===adapter.latest?.id&&o.epoch===adapter.epoch&&now-o.observedAt<3000?o:null;
}
function needsFresh(input,o,now=Date.now()){
 return !!input.requireAutoOn||!!input.requireSpeedOff||!!input.rewardDismiss||!!input.requireAutoOff||!!input.activityGift||['开始挑战','挑战','领取','领取奖励'].includes(input.label)||!o.capturedAt||now-o.capturedAt>2000;
}
module.exports={delay,take,needsFresh};
