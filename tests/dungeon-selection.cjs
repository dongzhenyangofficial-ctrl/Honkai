const assert=require('node:assert/strict'),w=require('../src/relic-workflow.cjs'),p=require('../app/product.cjs');
(async()=>{
 assert.equal(p.settings({...p.defaults,dungeon:'观火之径'}).dungeon,'观火之径');assert.throws(()=>p.settings({...p.defaults,dungeon:'whatever'}));
 let c=w.newContext('test');c.dungeon='观火之径';let commands=[];
 const frame=labels=>({id:'test',epoch:'test',observedAt:Date.now(),size:{width:1264,height:709},screens:[],targets:labels.map((label,i)=>({label,x:label==='进入'?1100:700,y:100+i*2}))});
 let o=frame(['魔占之径·侵蚀隧洞','挑战']);const io={observe:async()=>o,handle:async(a,x)=>commands.push(x)},storage={load:async()=>c,save:async x=>c=x};
 await w.tick({},io,storage);assert.equal(commands.at(-1).key,'Escape');assert.equal(c.detailProof,null);
 c.pending=null;o=frame(['星际和平指南','生存索引','观火之径','进入']);await w.tick({},io,storage);assert.equal(commands.at(-1).rowLabel,'观火之径');
 c.pending=null;o=frame(['星际和平指南','生存索引','魔占之径']);commands=[];for(let i=0;i<10;i++)await w.tick({},io,storage);assert(commands.some(x=>x.delta<0));assert(commands.some(x=>x.delta>0));
 assert.equal(w.recognize(frame(['观火之径·侵蚀隧洞','挑战'])).screen,'details');assert.equal(require('../src/activity-workflow.cjs').facts(frame(['观火之径·侵蚀隧洞','挑战'])).screen,'details');
 console.log('PASS dungeon selection: saved target, wrong dungeon rejected, selected row, bidirectional search, generic activity return');
})().catch(e=>{console.error(e);process.exitCode=1;});
