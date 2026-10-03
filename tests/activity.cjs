const assert=require('node:assert/strict'),{create,tick,facts}=require('../src/activity-workflow.cjs');
function frame(value,claim,title){return {id:'test',size:{width:1440,height:810},screens:[],targets:[{label:'每日实训',x:110,y:61},{label:String(value),x:257,y:270},{label:'500',x:1209,y:270},{label:title,x:300,y:375},...(claim?[{label:'领取',x:328,y:625}]:[])]};}
(async()=>{
 let c=create(),o=frame(100,true,'委托奖励'),actions=[];
 const io={observe:async()=>o,handle:async(a,x)=>actions.push(x)},storage={load:async()=>structuredClone(c),save:async x=>{c=structuredClone(x);}};
 const step=()=>tick({},io,storage);
 await step();c.stability.firstAt-=2000;await step();assert.equal(actions.at(-1).firstClaim,true);
 await step();assert.equal(actions.length,1);
 o=frame(200,true,'消耗体力');await step();c.stability.firstAt-=2000;await step();assert.equal(actions.length,2);
 o=frame(500,false,'已完成');await step();c.stability.firstAt-=2000;await step();assert.equal(actions.at(-1).activityGift,500);
 o={...o,screenshot:'gift-popup.png',targets:[{label:'获得物品',x:719,y:131}]};await step();assert.equal(c.rewardConfirmed,true);assert.equal(actions.at(-1).key,'Escape');
 o={...frame(500,false,'已完成'),screenshot:'all-claimed.png'};await step();assert.equal(c.status,'completed');assert.equal(c.rewardEvidence,'all-claimed.png');assert.equal(c.rewardPopupEvidence,'gift-popup.png');
 assert.equal(facts(frame(100,true,'a')).value,100);console.log('PASS activity: first-card loop, no duplicate while pending, 500 gift, reward evidence, completion');
})().catch(e=>{console.error(e);process.exitCode=1;});
