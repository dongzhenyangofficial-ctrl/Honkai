'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),vm=require('node:vm'),path=require('node:path');
async function cli(command,statuses){
  let shutdowns=0,spawns=0,reads=0,clock=0;const output=[];
  class Clock extends Date{static now(){return clock;}}
  const proc={argv:['node','cli',command],env:{},execPath:'node'};
  const context={process:proc,__dirname:path.resolve('scripts'),Date:Clock,AbortSignal,console:{log:v=>output.push(v),error:v=>output.push(v)},
    setTimeout:(fn,ms)=>{clock+=ms;queueMicrotask(fn);},
    require:name=>{
      if(name==='node:fs/promises')return {readFile:async()=>JSON.stringify({port:1,token:'fixture',pid:1})};
      if(name==='node:child_process')return {spawn:()=>{spawns++;throw Error('unexpected spawn');}};
      if(name==='../src/data-root.cjs')return '/offline';
      return require(name);
    },fetch:async url=>{
      if(url.endsWith('/shutdown')){shutdowns++;return {ok:true,json:async()=>({closing:true})};}
      const value=statuses[Math.min(reads++,statuses.length-1)];if(value===null)throw Error('offline');
      return {ok:true,json:async()=>value};
    }};
  await vm.runInNewContext(await fs.readFile('scripts/workflow-cli.cjs','utf8'),context);
  return {proc,output,reads,shutdowns,spawns};
}
test('close waits for controller exit, then reports closed',async()=>{
  const r=await cli('close',[{pid:1,shuttingDown:true},{pid:1,shuttingDown:true},null]);
  assert.equal(r.reads,3);assert.equal(r.shutdowns,1);assert.equal(r.spawns,0);
  assert.deepEqual(JSON.parse(r.output[0]),{closed:true});
});
test('start never reuses or duplicates a closing controller',async()=>{
  const r=await cli('start',[{pid:1,shuttingDown:true}]);
  assert.equal(r.proc.exitCode,1);assert.equal(r.spawns,0);assert.match(r.output[0],/HOST_SHUTTING_DOWN/);
});
test('start reuses only a headed controller with a window launch ID',async()=>{
  const ready={pid:1,browserMode:'headed',launchId:'existing'};
  const ok=await cli('start',[ready]);
  assert.deepEqual(JSON.parse(ok.output[0]),ready);
  assert.equal(ok.spawns,0);
  for(const status of [{...ready,browserMode:'headless'},{pid:1,browserMode:'headed',secondaryLaunchId:'old'}]){
    const r=await cli('start',[status]);
    assert.equal(r.proc.exitCode,1);
    assert.match(r.output[0],/VISIBLE_BROWSER_REQUIRED/);
    assert.equal(r.spawns,0);
    assert.equal(r.shutdowns,0);
  }
});
test('close timeout remains a failure instead of reporting success',async()=>{
  const r=await cli('close',[{pid:1,shuttingDown:true}]);
  assert.equal(r.proc.exitCode,1);assert.match(r.output[0],/HOST_CLOSE_TIMEOUT/);
});
test('close also waits for a legacy controller without a shuttingDown field',async()=>{
  const r=await cli('close',[{pid:1},{pid:1},null]);
  assert.equal(r.reads,3);assert.deepEqual(JSON.parse(r.output[0]),{closed:true});
});
