const assert=require('node:assert/strict'),{check,stable,limits}=require('../src/runtime-guard.cjs'),{assess}=require('../src/frame-quality.cjs'),{budget}=require('../src/runner-lifecycle.cjs');
const o={targets:[],screens:[],screenshot:'test'};
for(const state of ['loading','needs_input','waiting_for_evidence','unknown','battle']){
 const c={status:state};const screen=['needs_input','waiting_for_evidence'].includes(state)?'details':state;
 assert.equal(check(c,o,screen,1000),true);assert.equal(check(c,o,screen,1000+limits[state]),false);assert.equal(c.status,'timed_out');
}
let c={};check(c,o,'world',1000);assert.equal(check(c,o,'world',1000+limits.total),false);assert.equal(c.error,'TOTAL_TIMEOUT');
c={};check(c,o,'world',1000);assert.equal(check(c,o,'world',1000+limits.noProgress, {total:Infinity}),false);assert.equal(c.error,'NO_PROGRESS_TIMEOUT');
c={};assert.equal(check(c,o,'queue',0),true);assert.equal(check(c,o,'queue',100000000),true);
assert.equal(assess({...o,targets:[{label:'不稳定'}]}).usable,false);
assert.equal(assess({...o,targets:['不稳定','魔占之径','挑战','挑战次数5'].map(label=>({label}))}).usable,true);
c={};assert.equal(stable(c,'5',0),false);assert.equal(stable(c,'5',500),false);assert.equal(stable(c,'6',1000),false);assert.equal(stable(c,'6',2001),true);
assert.throws(()=>budget(0,90*60e3),/TOTAL_RUN_TIMEOUT/);
console.log('PASS runtime: all wait deadlines, total/no-progress, quality evidence, stable frames, request budget');
