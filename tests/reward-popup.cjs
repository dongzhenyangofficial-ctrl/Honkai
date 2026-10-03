const assert=require('node:assert/strict');
const popup=require('../src/reward-popup.cjs');
const {actions,run}=require('../src/daily-recovery.cjs');
const reward={id:'reward',epoch:'test',size:{width:1440,height:810},screens:[],screenshot:'reward.png',targets:[{label:'获得物品',x:720,y:131},{label:'点击空白处关闭',x:720,y:596}]};
const copy=x=>structuredClone(x);
function harness(workflow,c){
 let state=c,o=copy(reward);const commands=[];
 const storage={load:async()=>copy(state),save:async v=>{state=copy(v);}};
 return {commands,storage,io:{observe:async()=>copy(o),handle:async(a,cmd)=>commands.push(cmd)},get state(){return state;},set observation(v){o=v;},async step(){return workflow.tick({},this.io,storage);}};
}
(async()=>{
 assert.equal(popup.closeCommand(reward).label,'点击空白处关闭');
 assert.equal(popup.closeCommand({...reward,targets:[reward.targets[1]]}),null);
 assert.equal(popup.closeCommand({...reward,targets:[reward.targets[0]]}).key,'Escape');
 for(const stage of ['commission','activity']){
  const w=require('../src/'+stage+'-workflow.cjs'),c=w.create();
  if(stage==='commission')c.claimSubmitted=true;else c.rewardConfirmed=true;
  const h=harness(w,c);
  await h.step();assert.equal(h.commands[0].action,'click');assert.equal(h.commands[0].rewardDismiss,true);
  await h.step();assert.equal(h.commands.length,1); // Animation / delayed dismissal.
  h.state.pending.at-=6000;await h.step();assert.equal(h.commands.length,2); // First click ineffective.
  h.state.pending.at-=6000;await h.step();assert.equal(h.commands.length,3);
  h.state.pending.at-=6000;await h.step();assert.equal(h.state.error,'REWARD_CLOSE_NOT_CONFIRMED');
  assert.equal(h.commands.length,3);
  // Resume a persisted old Escape attempt on the same popup.
  const old=w.create();
  if(stage==='commission'){old.claimSubmitted=true;old.claimVerified=true;old.exiting=true;}
  else old.rewardConfirmed=true;
  old.pending={screen:'reward',kind:'dismiss',command:{action:'key',key:'Escape'},at:Date.now()-6000};
  const resumed=harness(w,old);await resumed.step();assert.equal(resumed.commands[0].action,'click');
  if(stage==='commission'){
   resumed.observation={...reward,targets:['委托','委托奖励','变更委托'].map(label=>({label}))};
   await resumed.step();assert.equal(resumed.commands.at(-1).key,'Escape');
   resumed.observation={...reward,screens:[{name:'world'}],targets:[]};
  }else resumed.observation={...reward,targets:[{label:'每日实训',x:110,y:61},{label:'500',x:257,y:270}]};
  await resumed.step();if(stage==='activity'){resumed.state.stability.firstAt-=2000;await resumed.step();}assert.equal(resumed.state.status,'completed');
  assert.equal(resumed.commands.some(cmd=>['领取奖励','领取'].includes(cmd.label)||cmd.activityGift),false);
 }
 const f={screen:'unknown',labels:reward.targets.map(t=>t.label)};
 assert.ok(actions(reward,f,{stage:'commission'}).close_reward);
 assert.equal(actions({...reward,targets:[reward.targets[1]]},{screen:'unknown',labels:['点击空白处关闭']},{stage:'commission'}).close_reward,undefined);
 // Recovery exposes the action and preserves verified reward state when resuming.
 let resumed,executed=0;
 const task={status:'needs_attention',error:'REWARD_CLOSE_NOT_CONFIRMED',claimSubmitted:true,claimVerified:true,exiting:true,pending:{screen:'reward'}};
 await run({adapter:{epoch:'test'},stage:'commission',execute:async()=>({context:copy(task)}),
  storage:{load:async()=>null,save:async()=>{},resume:async c=>{resumed=c;}},
  io:{observe:async()=>copy(reward),handle:async(a,cmd)=>{assert.equal(cmd.label,'点击空白处关闭');executed++;}},
  agent:{decide:async r=>{assert.ok(r.allowedActions.includes('close_reward'));return {observationId:r.observation.id,action:'close_reward',expected:'commission'};}}});
 assert.equal(executed,1);assert.equal(resumed.status,'running');assert.equal(resumed.claimVerified,true);assert.equal(resumed.claimSubmitted,true);assert.equal(resumed.pending,null);
 console.log('PASS reward popup: click dismissal, delayed frames, bounded retries, legacy Escape resume, recovery, no duplicate claims');
})().catch(e=>{console.error(e);process.exitCode=1;});
