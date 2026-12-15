// Replay local incident evidence only. No browser, game input or network.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {tick,newContext,recognize}=require('../src/relic-workflow.cjs');
const {OcrClient}=require('../src/ocr-client.cjs');
const root=path.resolve(process.argv[2]||'.dev-data/engine/artifacts/relic');
const clone=x=>structuredClone(x);
(async()=>{
 const vision=new OcrClient('relic-vision.py'),replayed=[];
 try{
  let c=newContext('replay'),o;const actions=[];
  const storage={load:async()=>clone(c),save:async v=>{c=clone(v);}};
  const io={observe:async()=>clone(o),handle:async(_,a)=>actions.push(a)};
  const step=()=>tick({},io,storage);
  for(const name of ['1791691401730','1791691442985','1791691491471','1791691508185','1791691538968']){
   const frame=JSON.parse(await fs.readFile(path.join(root,name+'.json'),'utf8'));
   const result=await vision.read(path.join(root,name+'.png'));
   assert.equal(result.auto,frame.relicVision.auto);assert.equal(result.speed,frame.relicVision.speed);
   replayed.push({name,screen:recognize(frame).screen,auto:result.auto,speed:result.speed});
   if(name==='1791691401730'){
    o={...frame,epoch:'replay'};await step();assert.equal(actions.length,0);assert.equal(c.speedDeferred,true);
   }else if(name==='1791691442985'){
    o={...frame,epoch:'replay'};await step();assert.equal(actions.at(-1).intent,'disable_auto');
    // Recorded run never performed these actions. Following effects are injected,
    // explicitly testing the controller contract, not inventing live success.
    o.relicVision.auto='off';await step();assert.equal(actions.at(-1).intent,'enable_speed');
    o.relicVision.speed='on';await step();assert.equal(actions.at(-1).requireAutoOff,true);
    o.relicVision.auto='on';await step();await step();assert.equal(c.status,'auto_ready');assert.equal(c.speedConfirmed,true);
   }else{
    o={...frame,epoch:'replay'};await step();assert.equal(c.autoState,'unknown');
   }
  }
  const files=(await fs.readdir(root)).filter(f=>/^179169\d+\.json$/.test(f));
  const observations=await Promise.all(files.map(async file=>({file,...JSON.parse(await fs.readFile(path.join(root,file),'utf8'))})));
  const start=Date.parse('2026-10-11T03:56:47Z'),end=Date.parse('2026-10-11T04:03:10Z');
  const before=observations.filter(o=>o.capturedAt>=start&&o.capturedAt<end);
  const sum=key=>before.reduce((n,o)=>n+(o.timing?.[key]||0),0);
  const recordedActions=(await fs.readFile(path.join(root,'actions.jsonl'),'utf8')).trim().split('\n').map(JSON.parse).filter(a=>Date.parse(a.time)>=start&&Date.parse(a.time)<end);
  const navigation=[];
  for(const input of recordedActions){
   const old=before.find(o=>o.id===input.observationId);if(!old)continue;
   const command={...input};if(command.action==='click'&&!command.label&&command.requiredLabels?.includes('星际和平指南'))command.intent='open_survival';
   // Replay eligibility at original decision time, before the old full OCR.
   const decisionAt=Date.parse(input.time)-(input.timing?.precheckMs||0);
   if(!require('../src/navigation-check.cjs').eligible(command,old,decisionAt))continue;
   const next=before.find(o=>o.epoch===old.epoch&&o.seq===old.seq+1);
   if(!next||next.capturedAt>Date.parse(input.time))continue; // must be pre-input
   const points=[...command.requiredLabels,command.rowLabel,command.label].filter(Boolean).map(label=>old.targets.find(t=>t.label===label));
   if(!command.label)points.push({x:command.x,y:command.y});
   const t=Date.now(),comparison=await vision.read(path.join(root,next.file.replace('.json','.png')),{compare:path.join(root,old.file.replace('.json','.png')),points});
   navigation.push({label:command.label||command.intent,original:old.file,fresh:next.file,unchanged:comparison.unchanged,comparisonMs:Date.now()-t,oldPrecheckMs:input.timing.precheckMs});
  }
  const supportFrame=before.find(o=>o.seq===40);
  assert.equal(require('../src/relic-support.cjs').next({},supportFrame).label,'ZZZ');
  const report={replayed,simulatedEffects:['auto off','speed on','auto on'],actions:actions.map(a=>a.intent||(a.requireAutoOff?'enable_auto':a.action)),prebattle:{frames:before.length,observationMs:sum('observationMs'),ocrMs:sum('normalizeAndOcrMs'),screenshotMs:sum('screenshotMs'),iconsMs:sum('iconsMs')},navigation};
  const dest=path.resolve('artifacts/verification/battle-controls-20261012');await fs.mkdir(dest,{recursive:true});await fs.writeFile(path.join(dest,'replay.json'),JSON.stringify(report,null,2));
  console.log('PASS saved PNG recognition, unknown -> off recovery, simulated effects, animation tri-state and prebattle replay',JSON.stringify(report));
 }finally{vision.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
