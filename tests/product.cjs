const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const p=require('../app/product.cjs'),{budget}=require('../src/relic-budget.cjs'),monthly=require('../src/monthly.cjs');
(async()=>{
 const s={...p.defaults,enabled:true},now=new Date('2026-09-27T01:00:00Z');
 assert.equal(p.due(s,null,null,now),true);assert.equal(p.due(s,{status:'completed'},null,now),false);
 assert.equal(p.due(s,null,{day:p.day(now),nextAt:+now+3600000},now),false);
 assert.equal(p.due(s,null,{day:p.day(now),nextAt:+now+3600000},new Date(+now+3600000)),true);
 assert.equal(p.due(s,null,null,new Date('2026-09-27T00:59:00Z')),false);
 assert.equal(p.day(new Date('2026-09-27T16:00:00Z')),'2026-09-28');
 assert.throws(()=>p.settings({...s,runs:-1}));assert.throws(()=>p.settings({...s,time:'25:00'}));
 for(const [start,count,batches,remaining] of [[260,0,[6],20],[240,0,[6],0],[300,0,[6,1],20],[249,2,[2],169],[20,5,[],20],[220,0,[5],20],[280,7,[6,1],0]]){
  const c={challengeLimit:count};let stamina=start,result=[];while(budget(c,stamina)){const b=budget(c,stamina);result.push(b);stamina-=b*40;assert(result.length<10);}
  assert.deepEqual(result,batches);assert.equal(stamina,remaining);assert(stamina<c.stopThreshold);
  assert.equal(budget(JSON.parse(JSON.stringify(c)),stamina),0,'restart must retain threshold');
 }
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'daily-retention-'));for(const n of ['old','keep'])await fs.writeFile(path.join(dir,n),'x');
 await fs.utimes(path.join(dir,'old'),new Date('2026-09-24T15:59:59Z'),new Date('2026-09-24T15:59:59Z'));await fs.utimes(path.join(dir,'keep'),new Date('2026-09-24T16:00:00Z'),new Date('2026-09-24T16:00:00Z'));await p.cleanup(dir,now);assert.deepEqual(await fs.readdir(dir),['keep']);await fs.unlink(path.join(dir,'keep'));await fs.rmdir(dir);
 const frame=(labels,screen)=>({targets:labels.map(label=>({label})),screens:screen?[{name:screen}]:[],size:{width:1440,height:810},screenshot:'monthly.png',id:'1'});
 assert(monthly.detect(frame(['列车补给凭证','今日领取'])));assert(!monthly.detect(frame(['列车补给凭证','领取','购买'])));assert(!monthly.detect(frame(['获得物品'])));
 const adapter={},commands=[],io={handle:async(a,cmd)=>commands.push(cmd)};
 await monthly.step(adapter,frame(['列车补给','剩余：14天'],'monthly'),io);
 assert.equal(commands.length,0);
 const claim=frame(['列车补给','点击领取今日补给'],'monthly');
 await monthly.step(adapter,{...claim,quality:{usable:false}},io);
 assert.equal(commands.length,0);
 await monthly.step(adapter,claim,io);await monthly.step(adapter,claim,io);
 assert.deepEqual(commands.map(x=>x.reason),['monthly-claim']);
 assert.deepEqual(commands[0].requiredLabels,['列车补给','点击领取今日补给']);
 await monthly.step(adapter,frame(['获得物品','点击空白处关闭']),io);
 assert.equal(commands[1].label,'点击空白处关闭');
 assert.equal(commands[1].requireScreen,'reward');
 assert.equal(await monthly.step(adapter,frame([],'world'),io),false);assert.equal(adapter.monthlyState.stage,'done');

 // Saved 11/09 frames show the same title and cue before and after the jade appears.
 const badge={...claim,size:{width:1440,height:900},targets:[
  {label:'列车补给',source:'ocr',x:720,y:104},
  {label:'点击领取今日补给',source:'ocr',x:720.5,y:748}
 ]};
 const revealed={...badge,targets:[...badge.targets,
  {label:'90',source:'ocr',x:720,y:496.5},{label:'星琼',source:'ocr',x:720,y:522}
 ]};
 const shifted={...revealed,targets:revealed.targets.map(t=>t===badge.targets[1]?{...t,y:752}:t)};
 assert.deepEqual(monthly.claimTarget(badge,'badge'),{x:720,y:585});
 assert.equal(monthly.claimTarget(revealed,'badge'),null,'reject a badge action after the fresh frame advances');
 assert.deepEqual(monthly.claimTarget(shifted,'revealed'),{x:720.5,y:752});
 assert.equal(monthly.claimTarget(badge,'revealed'),null);
 assert.equal(monthly.claimTarget({...revealed,targets:[...revealed.targets,{label:'购买'}]},'revealed'),null);

 const twoPhase={},phaseCommands=[],phaseIo={handle:async(a,cmd)=>phaseCommands.push(cmd)};
 await monthly.step(twoPhase,badge,phaseIo);
 await monthly.step(twoPhase,revealed,phaseIo);
 await monthly.step(twoPhase,revealed,phaseIo);
 twoPhase.monthlyState.retryAfter=0;
 await monthly.step(twoPhase,badge,phaseIo);
 assert.deepEqual(phaseCommands.map(({monthlyPhase,x,y})=>[monthlyPhase,x,y]),[
  ['badge',720,585],['revealed',720.5,748]
 ]);
 await monthly.step(twoPhase,revealed,phaseIo);
 twoPhase.monthlyState.retryAfter=0;
 await assert.rejects(monthly.step(twoPhase,revealed,phaseIo),/MONTHLY_REWARD_UNCONFIRMED/);
 assert.equal(phaseCommands.length,3);
 assert.equal(await monthly.step(twoPhase,frame([],'world'),phaseIo),false);

 const retryAdapter={},retries=[];
 const retryIo={handle:async(a,cmd)=>retries.push(cmd.reason)};
 await monthly.step(retryAdapter,claim,retryIo);
 retryAdapter.monthlyState.retryAfter=0;
 await monthly.step(retryAdapter,claim,retryIo);
 retryAdapter.monthlyState.retryAfter=0;
 await assert.rejects(monthly.step(retryAdapter,claim,retryIo),/MONTHLY_REWARD_UNCONFIRMED/);
 assert.deepEqual(retries,['monthly-claim','monthly-claim']);
 const relic=require('../src/relic-workflow.cjs');let context=relic.newContext('fixture');const low={id:'low',epoch:'fixture',observedAt:Date.now(),screenshot:'stamina-under-40.png',size:{width:1264,height:709},screens:[],targets:[{label:'星际和平指南',x:150,y:30},{label:'生存索引',x:150,y:50},{label:'20/300',x:1120,y:35}]};
 await relic.tick({}, {observe:async()=>low,handle:async()=>{throw Error('low stamina must not operate');}},{load:async()=>context,save:async c=>{context=c;}});assert.equal(context.status,'completed');assert.equal(context.stamina,20);assert.equal(context.completionEvidence,'stamina-under-40.png');
 console.log('PASS product: daily schedule, hourly catchup, rollover, three-day retention, quantity budget/resume, monthly recognition/reconciliation');
})().catch(e=>{console.error(e);process.exitCode=1;});
