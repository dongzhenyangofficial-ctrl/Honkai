const assert=require('node:assert/strict'),{create,tick}=require('../src/activity-workflow.cjs');
(async()=>{
 for(const value of [0,300,500]){
  let c=create(),popup=false,remaining=[100,200,300,400,500].filter(v=>v<=value),claimed=[];
  const io={observe:async()=>({id:'frame',size:{width:1440,height:810},screens:[],screenshot:popup?'popup.png':'progress.png',relicVision:{activityGifts:[100,200,300,400,500].map(v=>({value:v,claimable:remaining.includes(v)}))},targets:popup?[{label:'获得物品'},{label:'点击空白处关闭'}]:[{label:'每日实训'},{label:String(value),x:257,y:270},...[100,200,300,400,500].map((v,i)=>({label:String(v),x:479+i*182.5,y:270}))]}),handle:async(a,cmd)=>{if(cmd.activityGift){claimed.push(cmd.activityGift);remaining=remaining.filter(v=>v!==cmd.activityGift);popup=true;}else if(cmd.rewardDismiss)popup=false;}};
  const storage={load:async()=>structuredClone(c),save:async v=>{c=structuredClone(v);}};
  for(let i=0;i<25&&c.status==='running';i++){if(c.stability)c.stability.firstAt-=2000;await tick({},io,storage);}
  assert.equal(c.status,value===500?'completed':'partial');assert.equal(c.value,value);assert.equal(c.rewardEvidence,'progress.png');assert.deepEqual(claimed,[100,200,300,400,500].filter(v=>v<=value));
 }
 // Live game can claim every tier in one popup. Reconcile a stale retry from
 // the subsequent all-claimed frame without another click or invented reward.
 let c={...create(),status:'needs_attention',error:'ACTIVITY_ACTION_UNCONFIRMED',rewardConfirmed:true,rewardEvidence:'reward.png',pending:{kind:'gift',screen:'activity',at:Date.now()-31000}};
 const io={observe:async()=>({id:'claimed',size:{width:1440,height:810},screenshot:'claimed.png',targets:[{label:'每日实训'},{label:'500',x:257,y:270}],relicVision:{activityGifts:[100,200,300,400,500].map(value=>({value,claimable:false}))}}),handle:async()=>{throw Error('Must not click an already claimed gift');}};
 const storage={load:async()=>structuredClone(c),save:async v=>{c=structuredClone(v);}};
 await tick({},io,storage);assert.equal(c.pending,null);assert.equal(c.status,'running');c.stability.firstAt-=2000;
 await tick({},io,storage);assert.equal(c.status,'completed');assert.equal(c.rewardPopupEvidence,'reward.png');assert.equal(c.rewardEvidence,'claimed.png');
 console.log('PASS activity partial: all tiers, 0/300/500, confirmed popup, stale gift retry reconciled without input');
})().catch(e=>{console.error(e);process.exitCode=1;});
