const titles=['获得物品','获得奖励','领取成功'];
function closeCommand(o){
 const title=o.targets.find(t=>titles.includes(t.label));
 if(!title)return null;
 const hint=o.targets.find(t=>t.label==='点击空白处关闭');
 return hint?{action:'click',label:hint.label,rewardDismiss:true,requiredLabels:[title.label,hint.label]}:
  {action:'key',key:'Escape',requiredLabels:[title.label]};
}
// Each popup gets at most three clicks. Old Escape attempts do not consume them.
function retry(c,o,p,now=Date.now()){
 const command=closeCommand(o);
 if(now-p.at<5000)return 'wait';
 if(command?.rewardDismiss&&(c.rewardCloseAttempts||0)<3)return 'retry';
 return 'stop';
}
module.exports={closeCommand,retry};
