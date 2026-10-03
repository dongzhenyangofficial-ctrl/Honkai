const assert=require('node:assert/strict');
const {tick,newContext}=require('../src/relic-workflow.cjs');
const clone=x=>JSON.parse(JSON.stringify(x));
(async()=>{
 let c=newContext('test'),labels=['挑战成功','退出关卡','上轮挑战波次：6','×240','216/300+'],screen=null,commands=[];
 const io={observe:async()=>({epoch:'test',id:'test',observedAt:Date.now(),size:{width:1440,height:709},screens:screen?[{name:screen}]:[],targets:labels.map(label=>({label,x:label.includes('/300')?1213:500,y:label.includes('/300')?43:300}))}),handle:async(a,cmd)=>commands.push(cmd)};
 const storage={load:async()=>clone(c),save:async x=>{c=clone(x);}};
 const step=()=>tick({epoch:'test'},io,storage);
 await step();assert.equal(commands[0].intent,'exit_result');assert.equal(c.stamina,216);assert.equal(c.settlements.length,1);assert.equal(c.consumed,null);assert.deepEqual(c.completedBattles,[]);
 await step();assert.equal(commands.length,1);assert.equal(c.settlements.length,1);
 c.pending.at-=6000;await step();assert.equal(commands.length,2);assert.equal(c.settlements.length,1);
 screen='world';labels=[];await step();assert.equal(commands.at(-1).key,'F4');assert.equal(c.activeSettlement,null);
 screen=null;labels=['星际和平指南','生存索引','16/300+'];await step();assert.equal(c.status,'completed');assert.equal(commands.length,3);
 labels=['挑战失败','退出关卡'];await step();assert.equal(commands.at(-1).intent,'exit_result');assert.equal(c.settlements.length,2);
 console.log('PASS settlement: exit, repeated-frame/retry dedup, world continuation, low stamina stop, failure exit, no invented debit');
})().catch(e=>{console.error(e);process.exitCode=1;});
