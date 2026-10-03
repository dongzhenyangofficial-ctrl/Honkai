const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{EventEmitter}=require('node:events');
const {run}=require('../src/daily-run.cjs'),timing=require('../src/daily-timing.cjs'),p=require('../app/product.cjs'),{dateKey}=require('../src/daily-state.cjs');
(async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'daily-improvements-'));
 try{
  const day='2026-10-03';let state=null,failActivity=true,calls=[],stages=[],tickCount=0;
  const execute=repeatRelic=>run({day,repeatRelic,settings:{runs:2,dungeon:'观火之径'},load:async()=>structuredClone(state),save:async s=>{state=structuredClone(s);},wait:async()=>{},stage:async s=>stages.push(s),req:async q=>{
   calls.push(q);if(q.action==='ensure_scene')return {ready:true};
   if(q.action==='commission_initialize')return {runId:'commission'};
   if(q.action==='commission_tick')return {context:{status:'completed',runId:'commission',claimVerified:true,postClaimEvidence:'commission.png'}};
   if(q.action==='initialize')return {runId:'relic-'+tickCount,dungeon:'观火之径'};
   if(q.action==='tick'){tickCount++;return {context:{status:'completed',dungeon:'观火之径',completionEvidence:'relic.png',stamina:160,stopThreshold:161,settingsLocked:true}};}
   if(q.action==='activity_tick'){if(failActivity)throw Error('CLAIM_FAILED');return {context:{status:'completed',value:500,rewardEvidence:'activity.png'}};}
   return {};
  }});
  await assert.rejects(execute(false),/CLAIM_FAILED/);assert.equal(state.relic.status,'completed');const proof=structuredClone(state.relic);state.status='failed';failActivity=false;calls=[];stages=[];
  await execute(false);assert.equal(tickCount,1);assert.deepEqual(state.relic,proof);assert(!calls.some(q=>['initialize','tick','commission_tick'].includes(q.action)));assert.deepEqual(stages,['login','activity','closing']);
  calls=[];await execute(false);assert.equal(calls.length,0,'completed ordinary/manual resume is a no-op');
  await execute(true);assert.equal(tickCount,2,'explicit repeat is a new stamina plan');assert.equal(calls.find(q=>q.action==='initialize').resume,false);assert.equal(calls.find(q=>q.action==='initialize').challengeLimit,2);
  state.status='partial';state.activity={status:'partial',value:300};calls=[];await execute(false);assert.equal(calls.length,0,'partial cannot silently trigger a new plan');
  let requested=false;await assert.rejects(run({day,load:async()=>null,save:async()=>{},checkDay:()=>{throw Error('GAME_DAY_CHANGED');},req:async()=>{requested=true;}}),/GAME_DAY_CHANGED/);assert.equal(requested,false);
  // An unfinished relic resumes its original goal, never takes the new configured count.
  let resume;await assert.rejects(run({day,settings:{runs:60,dungeon:'魔占之径'},load:async()=>({date:day,commission:{status:'completed'},relic:{status:'failed',runId:'old',threshold:161}}),save:async()=>{},req:async q=>{if(q.action==='ensure_scene')return {ready:true};if(q.action==='initialize'){resume=q;throw Error('stop fixture');}return {};}}),/stop fixture/);assert.equal(resume.resume,true);assert.equal(resume.challengeLimit,undefined);assert.equal(resume.dungeon,undefined);
  const file=path.join(dir,'timing.json');assert.equal(timing.summary(await timing.read(file)),null);
  const a=await timing.begin(file,day,'scheduled',1000);await timing.stage(file,a,'commission',2000);await timing.stage(file,a,'relic',4000);await timing.stage(file,a,'activity',7000);await timing.finish(file,a,'failed',8000);
  let t=timing.summary(await timing.read(file),{now:18000,waiting:true});assert.equal(t.totalMs,7000);assert.equal(t.waitMs,10000);assert.deepEqual(t.last.stages,{login:1000,commission:2000,relic:3000,activity:1000});
  const b=await timing.begin(file,day,'scheduled',18000);await timing.stage(file,b,'activity',19000);await timing.finish(file,b,'completed',21000);
  t=timing.summary(await timing.read(file));assert.equal(t.count,2);assert.equal(t.totalMs,10000);assert.equal(t.waitMs,10000);assert.equal(t.stages.activity,3000);
  const c=await timing.begin(file,day,'manual',22000);await timing.touch(file,c,24000);t=timing.summary(await timing.read(file),{activeId:c,now:26000});assert.equal(t.last.durationMs,4000);
  t=timing.summary(await timing.read(file),{now:90000});assert.equal(t.last.durationMs,2000);assert.equal(t.last.status,'interrupted');assert.equal(t.incomplete,true,'reopen does not invent crash end time');
  const d=await timing.begin(file,day,'manual',100000);await timing.finish(file,d,'stopped',101000);t=timing.summary(await timing.read(file));assert.equal(t.last.status,'stopped');assert.equal(t.last.durationMs,1000);
  const before=new Date('2026-10-03T19:59:59Z'),after=new Date('2026-10-03T20:00:00Z');assert.equal(dateKey(before),'2026-10-03');assert.equal(dateKey(after),'2026-10-04');assert.equal(p.gameDay(before),dateKey(before));
  const settings={...p.defaults,enabled:true,time:'04:00'},paused={day:'2026-10-03',pausedDay:'2026-10-03'};
  assert.equal(p.due(settings,null,paused,before),false);assert.equal(p.due(settings,null,paused,after),true);assert.equal(p.nextAt(settings,null,paused,before),+after);
  assert.equal(p.due({...settings,time:'02:00'},null,null,new Date('2026-10-03T17:59:59Z')),false);assert.equal(p.due({...settings,time:'02:00'},null,null,new Date('2026-10-03T18:00:00Z')),true);
  assert.equal(p.due(settings,{status:'partial'},null,before),false);assert.equal(p.nextAt(settings,{status:'partial'},null,before),+after);
  const notices=[],opened=[];class Notification extends EventEmitter{static isSupported(){return true;}constructor(o){super();this.options=o;notices.push(this);}show(){}}
  const notifier=require('../app/notifications.cjs').create({Notification,open:kind=>opened.push(kind)});for(let i=0;i<10;i++)notifier.send('login');notifier.send('failed');notifier.send('failed');assert.equal(notices.length,2);notices[0].emit('click');assert.deepEqual(opened,['login']);notifier.reset();notifier.send('login');assert.equal(notices.length,3);
  console.log('PASS daily improvements: no duplicate stamina on claim retry, explicit repeat, partial, preserved resume target, 04:00 pause/reset, timing/retry/stop/crash/reopen, notification dedupe/click');
 }finally{await fs.rm(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
