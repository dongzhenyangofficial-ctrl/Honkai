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
 const frame=labels=>({targets:labels.map(label=>({label})),screens:[],size:{width:1440,height:810},screenshot:'monthly.png',id:'1'});
 assert(monthly.detect(frame(['列车补给凭证','今日领取'])));assert(!monthly.detect(frame(['列车补给凭证','领取','购买'])));assert(!monthly.detect(frame(['获得物品'])));
 let clicks=0,dismiss=0;const adapter={page:{bringToFront:async()=>{},mouse:{dblclick:async()=>{clicks++;}}},wait:async()=>{}},io={handle:async()=>{dismiss++;}};
 await monthly.step(adapter,frame(['列车补给凭证','今日领取']),io);await monthly.step(adapter,frame(['列车补给凭证','今日领取']),io);assert.equal(clicks,1);
 await monthly.step(adapter,frame(['获得物品']),io);assert.equal(dismiss,1);
 assert.equal(await monthly.step(adapter,{...frame([]),screens:[{name:'world'}]},io),false);assert.equal(adapter.monthlyState.stage,'done');
 const relic=require('../src/relic-workflow.cjs');let context=relic.newContext('fixture');const low={id:'low',epoch:'fixture',observedAt:Date.now(),screenshot:'stamina-under-40.png',size:{width:1264,height:709},screens:[],targets:[{label:'星际和平指南',x:150,y:30},{label:'生存索引',x:150,y:50},{label:'20/300',x:1120,y:35}]};
 await relic.tick({}, {observe:async()=>low,handle:async()=>{throw Error('low stamina must not operate');}},{load:async()=>context,save:async c=>{context=c;}});assert.equal(context.status,'completed');assert.equal(context.stamina,20);assert.equal(context.completionEvidence,'stamina-under-40.png');
 console.log('PASS product: daily schedule, hourly catchup, rollover, three-day retention, quantity budget/resume, monthly recognition/reconciliation');
})().catch(e=>{console.error(e);process.exitCode=1;});
