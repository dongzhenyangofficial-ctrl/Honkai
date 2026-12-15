'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const vm=require('node:vm');
const launch=require('../src/browser-startup.cjs');

async function cliFixture({failureLaunch='this-launch',readyAfterWait=null}={}){
  const file=path.resolve('scripts/workflow-cli.cjs'),source=await fs.readFile(file,'utf8');
  const started=Date.parse('2026-10-14T00:00:00.000Z');let time=started,waits=0,spawns=0;
  const output={logs:[],errors:[]};
  const record=launch.startupFailureRecord(Object.assign(Error('raw token=never-read'),{code:'NEW_WINDOW_AMBIGUOUS'}),{
    pid:8528,launchId:failureLaunch,startedAt:new Date(started).toISOString(),failedAt:new Date(started+1).toISOString(),evidencePath:'plan.json'});
  const fakeFs={mkdir:async()=>{},readFile:async filename=>{
    if(filename.endsWith('visible-connection.json')){
      if(readyAfterWait!==null&&waits>=readyAfterWait)return JSON.stringify({pid:8528,port:1,token:'offline'});
      throw Object.assign(Error('missing'),{code:'ENOENT'});
    }
    assert.ok(filename.endsWith('startup-failure.json'));return JSON.stringify(record);
  }};
  const processStub={env:{HONKAI_WINDOW_LAUNCH_ID:'this-launch'},execPath:'node',argv:['node',file,'start'],kill:()=>{},exitCode:0};
  class Clock extends Date{constructor(...args){super(...(args.length?args:[time]));}static now(){return time;}}
  const context={__dirname:path.dirname(file),process:processStub,Date:Clock,AbortSignal,
    console:{log:value=>output.logs.push(value),error:value=>output.errors.push(value)},
    setTimeout:(callback,ms)=>{waits++;time+=ms;queueMicrotask(callback);return 1;},
    fetch:async()=>({ok:true,json:async()=>({pid:8528,launchId:'this-launch',browserMode:'headed',active:null})}),
    require:name=>{
      if(name==='node:fs/promises')return fakeFs;
      if(name==='node:crypto')return {randomUUID:()=> 'this-launch'};
      if(name==='node:fs')return {openSync:()=>1,closeSync:()=>{}};
      if(name==='node:child_process')return {spawn:(_,args,opts)=>{
        assert.equal(opts.env.HONKAI_WINDOW_LAUNCH_ID,'this-launch');
        spawns++;return {pid:8528,unref:()=>{}};
      }};
      if(name==='../src/data-root.cjs')return '/offline';
      if(name==='../src/browser-startup.cjs')return launch;
      return require(name);
    }};
  await vm.runInNewContext(source,context,{filename:file});
  return {output,waits,spawns,processStub};
}

test('CLI reports a fresh same-launch structured startup failure instead of waiting for timeout',async()=>{
  const f=await cliFixture();
  assert.equal(f.waits,1);assert.equal(f.spawns,1);assert.equal(f.processStub.exitCode,1);
  const failure=JSON.parse(f.output.errors.at(-1));
  assert.equal(failure.error,'HOST_START_FAILED:NEW_WINDOW_AMBIGUOUS');
  assert.equal(failure.startupFailure.launchId,'this-launch');
  assert.equal(failure.startupFailure.evidencePath,'plan.json');
  assert.equal(JSON.stringify(f.output).includes('token='),false);
});

test('CLI ignores another launch failure and waits for this child without another spawn',async()=>{
  const f=await cliFixture({failureLaunch:'old-launch',readyAfterWait:2});
  assert.equal(f.waits,2);assert.equal(f.spawns,1);assert.equal(f.processStub.exitCode,0);
  assert.deepEqual(f.output.errors,[]);assert.equal(JSON.parse(f.output.logs[0]).pid,8528);
});

test('an unmatched failure never triggers another spawn or sends the CLI to raw host logs',async()=>{
  const f=await cliFixture({failureLaunch:'old-launch'});
  assert.equal(f.waits,90);assert.equal(f.spawns,1);assert.equal(f.processStub.exitCode,1);
  assert.equal(f.output.errors.at(-1),'HOST_START_TIMEOUT: no matching startup failure record; no automatic restart.');
});

test('browser host records safe startup failure before its own browser cleanup can terminate it',async()=>{
  const file=path.resolve('scripts/browser-host.cjs'),source=await fs.readFile(file,'utf8');
  const actions=[],files=new Map();let closeListener,closed=false;
  const browser={pages:()=>[{url:()=> 'about:blank'}],on:(_,listener)=>{closeListener=listener;},close:async()=>{
    actions.push('browser-close');if(!closed){closed=true;closeListener?.();}
  }};
  const fakeFs={mkdir:async()=>{},writeFile:async(filename,data)=>{actions.push('write:'+path.basename(filename));files.set(filename,data);},
    rename:async(from,to)=>{files.set(to,files.get(from));files.delete(from);},unlink:async()=>{}};
  const processStub={pid:8528,env:{HONKAI_BACKGROUND:'1',HONKAI_SECONDARY_PLAN:'unused',HONKAI_WINDOW_LAUNCH_ID:'this-launch'},
    on:()=>{},exit:()=>actions.push('process-exit'),exitCode:0};
  browser.addInitScript=async()=>{
    throw Object.assign(Error('raw token=not-in-structured-failure'),{code:'PAGE_SETUP_FAILED'});
  };
  const context={process:processStub,console:{log:()=>{},error:()=>{}},setImmediate,
    require:name=>{
      if(name==='playwright')return {chromium:{launchPersistentContext:async(profile,options)=>{actions.push(options);return browser;}}};
      if(name==='node:fs/promises')return fakeFs;
      if(name==='../src/browser-adapter.cjs')return {BrowserAdapter:class {}};
      if(name==='../src/codex-agent.cjs')return {CodexAgent:class {}};
      if(name==='../src/data-root.cjs')return '/offline';
      if(name==='../src/task-queue.cjs')return {TaskQueue:class {}};
      if(name==='../src/browser-startup.cjs')return launch;
      if(name==='../src/browser-options.cjs')return require('../src/browser-options.cjs');
      return require(name);
    }};
  // The host source ends with signal registration, so expose the bootstrap's
  // promise for this offline fixture without launching a process or browser.
  const executable=source.replace('(async () => {','var bootstrap=(async () => {')+'\nbootstrap;';
  await vm.runInNewContext(executable,context,{filename:file});
  const entry=[...files].find(([name])=>name.endsWith('startup-failure.json'));
  assert.ok(entry);const failure=JSON.parse(entry[1]);
  assert.ok(actions.some(item=>item.headless===false && item.viewport===null && !item.args));
  assert.equal(failure.errorCode,'PAGE_SETUP_FAILED');assert.equal(failure.launchId,'this-launch');
  assert.equal(failure.pid,8528);assert.equal(JSON.stringify(failure).includes('token='),false);
  assert.ok(actions.indexOf('write:startup-failure.json.tmp')<actions.indexOf('browser-close'));
});
