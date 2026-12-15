const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {tick,newContext}=require('../src/relic-workflow.cjs');
const clone=structuredClone;
const frame=(labels,screen)=>({epoch:'test',id:'test:1',observedAt:Date.now(),screenshot:'fixture.png',size:{width:1440,height:900},screens:screen?[{name:screen}]:[],targets:labels.map(label=>({label,x:label.includes('/300')?1250:100,y:label.includes('/300')?75:100})),quality:{usable:true}});
const team=frame(['队伍','开始挑战']);
async function run(o,patch={},error){
 let c={...newContext('test'),pending:{action:'开始挑战',screen:'team',at:Date.now()-40000},detailProof:{epoch:'test',at:Date.now(),stamina:253,batch:6},support:{phase:'done'},...patch};
 const actions=[],storage={load:async()=>clone(c),save:async v=>{c=clone(v);}};
 const step=async current=>tick({}, {observe:async()=>clone(current),handle:async(_,a)=>{actions.push(a);if(error)throw Error(error);}},storage);
 await step(o);return {get c(){return c;},actions,step};
}
(async()=>{
 let r=await run(team);
 assert.equal(r.actions.length,1);assert.equal(r.actions[0].key,'Escape');assert.equal(r.actions[0].intent,'recheck_start');
 assert.deepEqual(r.actions[0].requiredLabels,['队伍','开始挑战']);assert.equal(r.c.detailProof,null);assert.equal(r.c.support,undefined);
 assert.equal(r.c.startReconciliations,1);assert.equal(r.c.consumed,null);assert.deepEqual(r.c.completedBattles,[]);
 await r.step(frame(['魔占之径·侵蚀隧洞','挑战','253/300+','挑战次数6','×240']));
 assert.equal(r.actions.at(-1).label,'挑战');assert.equal(r.c.detailProof.stamina,253);
 r=await run(team,{pending:{action:'开始挑战',screen:'team',at:Date.now()}});assert.equal(r.actions.length,0);
 r=await run(frame(['1/12'],'battle'));assert.ok(!r.actions.some(a=>a.intent==='recheck_start'));
 r=await run(team,{startReconciliations:2});assert.equal(r.actions.length,0);assert.equal(r.c.error,'START_CHALLENGE_NOT_ACCEPTED');
 r=await run({...team,quality:{usable:false}});assert.equal(r.actions.length,0);
 r=await run(team,{},'ACTION_PRECONDITION_CHANGED');assert.equal(r.c.pending.action,'开始挑战');assert.ok(r.c.detailProof);assert.equal(r.c.startReconciliations,undefined);
 // Optional real incident replay; portable fixtures above always run.
 const file=path.resolve(__dirname,'../.dev-data/engine/artifacts/relic/1792380578388.json');
 if(fs.existsSync(file)){
  const o=JSON.parse(fs.readFileSync(file));o.epoch='test';
  r=await run(o);assert.equal(r.actions[0].intent,'recheck_start');assert.equal(r.c.agentCalls,0);
 }
 const full=frame(['队伍','开始挑战','背包内遗器持有数量已达上限，请先清理']);
 r=await run(full);assert.equal(r.c.status,'blocked');assert.equal(r.c.error,'RELIC_INVENTORY_FULL');
 assert.equal(r.c.pending,null);assert.equal(r.actions.length,0);assert.equal(r.c.blockedEvidence,full.screenshot);
 assert.deepEqual(r.c.completedBattles,[]);assert.equal(r.c.consumed,null);
 r=await run({...full,quality:{usable:false}});assert.equal(r.actions.length,0);assert.notEqual(r.c.status,'blocked');
 const actual=path.resolve(__dirname,'../.dev-data/engine/artifacts/relic/1792380943763.json');
 if(fs.existsSync(actual)){const o=JSON.parse(fs.readFileSync(actual));o.epoch='test';r=await run(o);assert.equal(r.c.error,'RELIC_INVENTORY_FULL');assert.equal(r.actions.length,0);}
 console.log('PASS start reconciliation: no blind retry, fresh details, bounded attempts, stale/quality/battle guards and incident replay');
})().catch(e=>{console.error(e);process.exitCode=1;});
