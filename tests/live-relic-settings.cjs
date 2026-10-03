const assert=require('node:assert/strict');
const {apply}=require('../src/live-relic-settings.cjs');
const {newContext,tick}=require('../src/relic-workflow.cjs');
(async()=>{
 let c={...newContext('test'),dungeon:'霜风之径',challengeLimit:1,stopThreshold:158,dungeonSearch:{old:true},pending:{action:'scroll'},recoveryAfter:Date.now()+30000};
 assert.equal(apply(c,{dungeon:'魔占之径',runs:0},'guide_index'),true);
 assert.equal(c.stopThreshold,undefined);assert.equal(c.challengeLimit,undefined);assert.equal(c.pending,undefined);assert.equal(c.dungeonSearch,undefined);
 assert.equal(apply(c,{dungeon:'魔占之径',runs:2},'guide_index'),true);assert.equal(c.challengeLimit,2);
 assert.equal(apply(c,{dungeon:'霜风之径',runs:5},'details'),false);assert.equal(c.settingsLocked,true);assert.equal(c.dungeon,'魔占之径');
 assert.equal(apply(c,{dungeon:'霜风之径',runs:5},'world'),false);
 c={...newContext('test'),dungeon:'霜风之径',challengeLimit:1,stopThreshold:158,dungeonSearch:{old:true}};
 const commands=[];
 const o={id:'frame',epoch:'test',simulation:true,size:{width:1440,height:810},screens:[],targets:[{label:'星际和平指南',x:120,y:39},{label:'生存索引',x:120,y:61},{label:'魔占之径',x:690,y:265},{label:'进入',x:1170,y:280},{label:'158/300+',x:1280,y:50}]};
 await tick({epoch:'test'},{observe:async()=>o,settings:async()=>({dungeon:'魔占之径',runs:2}),handle:async(a,cmd)=>commands.push(cmd)},
 {load:async()=>structuredClone(c),save:async v=>{c=structuredClone(v);}});
 assert.equal(commands[0].rowLabel,'魔占之径');assert.equal(c.stopThreshold,118);assert.equal(c.challengeLimit,2);
 console.log('PASS live settings: next-tick dungeon switch, reset search and stamina threshold, unlimited mode, lock after entry');
})().catch(e=>{console.error(e);process.exitCode=1;});
