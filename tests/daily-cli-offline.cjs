// Execute the actual CLI with real isolated files, but no network or subprocesses.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const timing=require('../src/daily-timing.cjs'),{dateKey}=require('../src/daily-state.cjs');
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'daily-cli-offline-'));
 try{
  const day=dateKey(),dir=path.join(root,'artifacts/daily'),file=path.join(dir,day+'.json');await fs.mkdir(path.join(root,'artifacts/host'),{recursive:true});await fs.writeFile(path.join(root,'artifacts/host/connection.json'),JSON.stringify({port:1,token:'fixture'}));
  let fail=true,staminaRuns=0,spawned=0,closed=0;const messages=[];
  async function cli(extra={}){
   const proc={env:{RELIC_RUNS:'2',RELIC_DUNGEON:'观火之径',...extra},argv:[],pid:43210,execPath:'fixture-node'};
   const lifecycleContext={module:{exports:{}},process:proc,require:name=>name==='./data-root.cjs'?root:name.startsWith('./')?require('../src/'+name.slice(2)):require(name)};
   vm.runInNewContext(await fs.readFile('src/runner-lifecycle.cjs','utf8'),lifecycleContext);
   const context={process:proc,__dirname:path.resolve('scripts'),console:{log:s=>messages.push(s),error:s=>messages.push(s)},setTimeout,AbortSignal,
    require:name=>name==='node:child_process'?{execFile:(exe,args,options,callback)=>{spawned++;if(args.at(-1)==='close')closed++;callback(null,'','');}}:name==='../src/data-root.cjs'?root:name==='../src/runner-lifecycle.cjs'?lifecycleContext.module.exports:name.startsWith('../src/')?require(name):require(name),
    fetch:async(url,options)=>{assert.match(url,/127\.0\.0\.1:1/);const q=JSON.parse(options.body);let result={};
     if(q.action==='ensure_scene')result={ready:true};if(q.action==='commission_initialize')result={runId:'commission'};
     if(q.action==='commission_tick')result={context:{status:'completed',runId:'commission',claimVerified:true,postClaimEvidence:'commission.png'}};
     if(q.action==='initialize'){staminaRuns++;result={runId:'relic',dungeon:'观火之径'};}
     if(q.action==='tick')result={context:{status:'completed',stamina:100,stopThreshold:101,dungeon:'观火之径',completionEvidence:'relic.png'}};
     if(q.action==='activity_tick'){if(fail)throw Error('fixture claim failed');result={context:{status:'completed',value:500,rewardEvidence:'activity.png'}};}
     return {ok:true,json:async()=>result};}
   };
   await vm.runInNewContext(await fs.readFile('scripts/daily-cli.cjs','utf8'),context);return proc.exitCode||0;
  }
  await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'session.json'),JSON.stringify({status:'running',deadline:Date.now()+1200000}));
  assert.equal(await cli(),1);assert.equal(closed,1);assert.equal(JSON.parse(await fs.readFile(path.join(dir,'session.json'))).status,'failed');let state=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(state.status,'failed');assert.equal(state.activity.status,'failed');assert.equal(state.relic.status,'completed');let t=timing.summary(await timing.read(path.join(dir,'timing-'+day+'.json')));assert.equal(t.last.status,'failed');assert('activity' in t.last.stages);
  fail=false;assert.equal(await cli(),0);assert.equal(staminaRuns,1,'actual CLI retry skips completed relic');state=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(state.status,'completed');t=timing.summary(await timing.read(path.join(dir,'timing-'+day+'.json')));assert.equal(t.count,2);assert.equal(t.last.status,'completed');assert(!('relic' in t.last.stages));
  const before=spawned;await cli();assert.equal(spawned,before,'terminal CLI must not even start a browser');assert.equal((await fs.readdir(path.join(root,'artifacts/relic'))).includes('runner.lock'),false);
  assert.equal(await cli({HONKAI_REPEAT_RELIC:'1'}),0);assert.equal(staminaRuns,2);
  console.log('PASS actual daily CLI offline: failure finalization, disk resume without duplicate stamina, timing attempts/stages, terminal no browser, explicit repeat and lock cleanup');
 }finally{await fs.rm(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
