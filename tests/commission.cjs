const assert=require('node:assert/strict'),{create,tick}=require('../src/commission-workflow.cjs');
(async()=>{
 let c=create(),index=0;const commands=[];
 const frames=[{screens:[{name:'world'}],targets:[]},...[
 ['委托','好友','商店'],['委托','委托奖励','变更委托','领取奖励'],['获得物品'],['委托','委托奖励','变更委托'],['委托','好友','商店']
 ].map(labels=>({screens:[],targets:labels.map(label=>({label}))})),{screens:[{name:'world'}],targets:[]}];
 const io={observe:async()=>({...frames[index],id:String(index),screenshot:'frame-'+index+'.png'}),handle:async(a,cmd)=>{commands.push(cmd);index++;}};
 const storage={load:async()=>structuredClone(c),save:async v=>{c=structuredClone(v);}};
 for(let n=0;n<7;n++)await tick({},io,storage);
 assert.equal(c.status,'completed');assert.equal(c.claimVerified,true);assert.equal(commands.filter(x=>x.label==='领取奖励').length,1);assert.equal(commands.length,6);
 assert.equal(c.postClaimEvidence,'frame-4.png');assert.equal(c.rewardEvidence,'frame-3.png');
 c=create();index=2;io.handle=async(a,cmd)=>commands.push(cmd);
 await tick({},io,storage);const count=commands.length;await tick({},io,storage);assert.equal(commands.length,count);assert.equal(c.claimVerified,false);
 c.pending.at-=91000;await tick({},io,storage);assert.equal(c.status,'needs_attention');
 c=create();const empty={screens:[],targets:['委托','委托奖励i','变更委托','委托正在进行中，请等待奖励帕！','已进行：0/30小时'].map(label=>({label}))};
 io.observe=async()=>empty;await tick({},io,storage);assert.equal(c.noRewardsAvailable,true);assert.equal(c.claimVerified,false);
 io.observe=async()=>({screens:[{name:'world'}],targets:[]});await tick({},io,storage);assert.equal(c.status,'completed');
 const {resumeContext}=require('../src/commission-workflow.cjs');
 c=resumeContext({...create(),claimSubmitted:true,claimAttempts:2,claimAttemptAt:1,claimVerified:false,keyRetries:1,worldClickRetries:2,pending:{screen:'world'},error:'old',runtime:{},stability:{}});
 assert.equal(c.keyRetries,undefined);assert.equal(c.pending,null);assert.equal(c.error,undefined);assert.equal(c.claimAttempts,2);assert.equal(c.claimSubmitted,true);
 commands.length=0;await tick({},io,storage);assert.equal(commands[0].key,'Escape');assert.equal(commands[0].intent,'open_phone');
 for(let n=0;n<2;n++){c.pending.at-=5100;await tick({},io,storage);}
 c.pending.at-=5100;await tick({},io,storage);
 assert.equal(c.error,'MENU_TRANSITION_NOT_CONFIRMED');assert.equal(commands.length,3);assert.ok(commands.every(x=>x.action==='key'));
 // A delayed login popup can arrive while a previous commission claim awaits proof.
 c={...create(),claimSubmitted:true,claimAttemptAt:Date.now()};commands.length=0;
 const adapter={};
 const show=(screen,labels=[])=>{
  io.observe=async()=>({screens:[{name:screen}],targets:labels.map(label=>({label})),size:{width:1440,height:900},id:screen});
  return tick(adapter,io,storage);
 };
 await show('monthly',['列车补给','剩余：14天','点击领取今日补给']);
 assert.equal(c.phase,'monthly');
 await show('unknown',['获得物品','点击空白处关闭']);
 assert.equal(c.phase,'monthly');
 assert.equal(c.claimVerified,false);
 assert.equal(c.rewardEvidence,undefined);
 assert.deepEqual(commands.map(x=>x.reason),['monthly-claim','monthly-dismiss']);
 assert.deepEqual(c.history,[]);
 await show('world');
 assert.equal(commands.at(-1).intent,'open_phone');
 await show('unknown',['委托','委托奖励','变更委托','委托正在进行中','已进行：0/30小时']);
 assert.equal(c.claimVerified,true);
 console.log('PASS offline commission: independent lifecycle, verified reward then exit, duplicate prevention, uncertain claim stops');
})().catch(e=>{console.error(e);process.exitCode=1;});
