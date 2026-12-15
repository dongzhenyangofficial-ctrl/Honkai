'use strict';
const assert=require('node:assert/strict');
const {tick,newContext,recognize}=require('../src/relic-workflow.cjs');
const {contracts}=require('../src/relic-recovery.cjs');
const clock=Date.now;
let now=1800000000000;
Date.now=()=>now;
const frame=(screen,labels=[])=>({id:'test:'+now,epoch:'test',observedAt:now,capturedAt:now,
  screenshot:'fixture.png',size:{width:1440,height:900},quality:{usable:true},
  screens:screen==='world'?[{name:screen}]:[],targets:labels.map(label=>({label,x:120,y:84}))});
(async()=>{
  let c=newContext('test'),o=frame('world'),actions=[];
  const storage={load:async()=>structuredClone(c),save:async value=>{c=structuredClone(value);}};
  const io={observe:async()=>o,handle:async(_,command)=>{actions.push(command);now+=9000;}};
  const step=()=>tick({},io,storage);
  await step();
  assert.equal(actions[0].key,'F4');assert.equal(actions[0].requireScreen,'world');
  assert.equal(c.pending.at,now,'post-input OCR must not immediately expire the pending action');
  now+=50;await step();assert.equal(actions.length,1,'cached pre-transition world must not cause a second F4');
  o=frame('guide',['星际和平指南','每日实训']);await step();
  assert.equal(actions.length,2);assert.equal(actions[1].intent,'open_survival');
  const world=frame('world');assert.equal(contracts(world,recognize(world),c).open_guide.command.requireScreen,'world');
  // A failed toggle may still be retried after the acknowledgment window,
  // with the same fresh-world precondition enforced by the executor.
  c=newContext('test');o=frame('world');actions=[];await step();now+=6000;await step();
  assert.equal(actions.length,2);assert.equal(actions[1].requireScreen,'world');
  // Revisiting two known navigation screens must not reset the no-progress clock.
  c=newContext('test');o=frame('world');actions=[];await step();
  const started=c.runtime.startedAt;
  c.pending=null;o=frame('guide',['星际和平指南','每日实训']);await step();
  const progress=c.runtime.lastProgressAt;
  now=progress+180001;c.pending=null;o=frame('world');await step();
  assert.equal(c.error,'NO_PROGRESS_TIMEOUT');assert.ok(now-started<20*60e3);
  // Normal automatic battle keeps its existing 20-minute allowance.
  c=newContext('test');o=frame('battle',['1/12']);o.targets[0]={label:'1/12',x:70,y:30};
  o.relicVision={auto:'on',speed:'on'};await step();now+=180001;await step();
  assert.notEqual(c.status,'timed_out');
  o=frame('world');await step();assert.notEqual(c.status,'timed_out','returning from a long battle starts a new navigation window');
  console.log('PASS navigation latency: guarded F4, slow OCR acknowledgment, bounded cycling, unchanged battle budget');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{Date.now=clock;});
