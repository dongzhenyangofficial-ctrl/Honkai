const assert=require('node:assert/strict');
const {tick,newContext}=require('../src/relic-workflow.cjs');
const {next}=require('../src/dungeon-search.cjs');
function frame(index,seq,total=90){
 return {id:String(seq),epoch:'test',simulation:true,observedAt:Date.now(),size:{width:1440,height:810},screens:[],
 targets:[{label:'星际和平指南',x:120,y:39},{label:'生存索引',x:120,y:61},{label:'侵蚀隧洞',x:275,y:642},
 ...Array.from({length:Math.min(4,total-index)},(_,i)=>[{label:`副本${index+i}之径`,x:690,y:265+i*102},{label:'进入',x:1170,y:280+i*102}]).flat()]};
}
async function search(start,target,total=90){
 let c={...newContext('test'),dungeon:`副本${target}之径`,scrolls:999},index=start,seq=0;
 const commands=[];
 const storage={load:async()=>structuredClone(c),save:async v=>{c=structuredClone(v);}};
 const io={observe:async()=>frame(index,seq++,total),handle:async(a,cmd)=>{
  commands.push(cmd);if(cmd.action==='scroll'){assert.equal(cmd.count,8);index=Math.max(0,Math.min(total-4,index+(cmd.delta>0?2:-2)));}
 },agent:{decide:async()=>{throw Error('Unexpected recovery');}}};
 for(let i=0;i<150;i++){await tick({epoch:'test'},io,storage);if(commands.at(-1)?.label==='进入')return {commands,c};}
 throw Error('Search did not enter target');
}
(async()=>{
 const deep=await search(0,89);
 assert.ok(deep.commands.filter(c=>c.action==='scroll').length>25);
 assert.ok(deep.commands.filter(c=>c.action==='scroll').every(c=>c.delta>0));
 assert.equal(deep.commands.at(-1).rowLabel,'副本89之径');
 const above=await search(12,0,20),directions=above.commands.filter(c=>c.action==='scroll').map(c=>Math.sign(c.delta));
 const turn=directions.indexOf(-1);assert.ok(turn>0);assert.ok(directions.slice(turn).every(d=>d===-1));
 const state={dungeon:'不存在之径'};
 let result;for(let i=0;i<7;i++)result=next(state,frame(0,i,4));
 assert.equal(result.reason,'DUNGEON_NOT_FOUND');
 const delayed={dungeon:'测试之径'};
 next(delayed,frame(0,0));next(delayed,frame(0,1));
 assert.ok(next(delayed,frame(2,2)).command.delta>0);assert.equal(delayed.dungeonSearch.dungeons.unchanged,0);
 assert.equal(next(delayed,frame(2,2)).wait,true);
 const separate={dungeon:'测试之径'};
 const category={...frame(0,0),targets:[{label:'生存索引',x:120,y:61},{label:'饰品提取',x:275,y:260}]};
 for(let i=0;i<4;i++)next(separate,{...category,id:String(i)});
 assert.equal(separate.dungeonSearch.categories.direction,-1);
 assert.ok(next(separate,frame(0,5)).command.delta>0);
 console.log('PASS dungeon search: deep target beyond 25 batches, one boundary reversal, stationary limit, delayed progress, duplicate frame, independent panes');
})().catch(e=>{console.error(e);process.exitCode=1;});
