const assert=require('node:assert/strict');
const {tick,newContext}=require('../src/relic-workflow.cjs');
const {next}=require('../src/relic-support.cjs');
const frame=(labels)=>({id:'test',epoch:'test',observedAt:Date.now(),simulation:true,screenshot:'fixture',size:{width:1440,height:709},targets:labels.map(label=>({label,x:label==='银狼'||label==='花火'?1100:200,y:200})),screens:[]});
const team=frame(['队伍','开始挑战','支援']);
const support=frame(['角色列表','支援角色','zzz','入队','花火']);
const wolf=frame(['角色列表','支援角色','zzz','入队','银狼']);
async function run(frames,{rejectConfirm=false}={}){
 let c={...newContext('test'),detailProof:{epoch:'test',at:Date.now()}},actions=[];
 const storage={load:async()=>structuredClone(c),save:async value=>{c=structuredClone(value);}};
 for(const o of frames)await tick({epoch:'test'},{observe:async()=>o,handle:async(_,a)=>{if(rejectConfirm&&a.intent==='support_confirm')throw Error('ACTION_PRECONDITION_CHANGED');actions.push(a);}},storage);
 return {c,actions};
}
(async()=>{
 let r=await run([team,support,support,wolf,team,team]);
 assert.deepEqual(r.actions.map(a=>a.label||a.key),['支援','支援角色','zzz','入队','开始挑战']);
 assert.equal(r.c.support.result,'zzz_silver_wolf');
 r=await run([team,support,wolf,wolf,wolf,wolf,wolf],{rejectConfirm:true});
 assert.equal(r.c.support.phase,'verify');
 assert.equal(r.c.retryCounts['roster:support_confirm'],0);
 assert.equal(r.c.agentCalls,0);
 r=await run([team,support,support,wolf,team,team]);
 assert.ok(r.c.detailProof);
 const selected=frame(['角色列表','支援角色','ZZZ','银狼','支援详情','确认']);
 r=await run([team,support,selected,selected,selected,team,team]);
 assert.deepEqual(r.actions.map(a=>a.label||a.key),['支援','支援角色','ZZZ','确认','开始挑战']);
 assert.equal(r.c.support.result,'zzz_silver_wolf');
 assert.equal(next({support:{phase:'done',result:'zzz_silver_wolf',owner:'ZZZ'}},selected).label,'确认');
 // Replay the real selection UI: its commit button is 确认, not 入队.
 const fs=require('node:fs'),path=require('node:path');
 const file=path.join(__dirname,'../.dev-data/engine/artifacts/relic/1790922250217.json');
 if(fs.existsSync(file)){
  const observed=JSON.parse(fs.readFileSync(file,'utf8'));
  const command=next({support:{phase:'verify',owner:'ZZZ'}},observed);
  assert.equal(command.label,'确认');assert.equal(command.intent,'support_confirm');
 }
 r=await run([team,support,support,support,team]);
 assert.deepEqual(r.actions.map(a=>a.label||a.key),['支援','支援角色','zzz','Escape','开始挑战']);
 assert.equal(r.c.support.result,'own_team');
 const empty=frame(['支援角色','入队']);
 r=await run([team,empty,empty,team]);
 assert.deepEqual(r.actions.map(a=>a.label||a.key||a.action),['支援','scroll','Escape','开始挑战']);
 assert.equal(r.c.support.result,'own_team');
 const c={support:{phase:'search',scrolls:0}};
 assert.equal(next(c,frame(['支援角色','ZZZ（备注）'])).label,'ZZZ（备注）');
 assert.equal(next({support:{phase:'search',scrolls:0}},frame(['支援角色','zzzSomeone'])).action,'scroll');
 // A Silver Wolf belonging to another row cannot authorize joining zzz's character.
 const wrong=frame(['支援角色','zzz','入队','银狼']);wrong.targets.find(t=>t.label==='银狼').x=200;
 assert.equal(next({support:{phase:'verify',owner:'zzz'}},wrong).key,'Escape');
 const actualFile=path.join(__dirname,'../.dev-data/engine/artifacts/relic/1790924376692.json');
 if(fs.existsSync(actualFile)){
  const actual=JSON.parse(fs.readFileSync(actualFile,'utf8'));
  actual.targets=actual.targets.filter(t=>!/zzz/i.test(t.label));
  assert.ok(require('../src/relic-support.cjs').selected(actual));
  const command=next({support:{phase:'verify',owner:'ZZZ'}},actual);
  assert.ok(command.requiredLabels.every(label=>actual.targets.some(t=>t.label===label)));
  assert.equal(command.label,'确认');
 }
 console.log('PASS support: open, owner selection, Silver Wolf verification, fallback, no repeated open/start');
})().catch(e=>{console.error(e);process.exitCode=1;});
