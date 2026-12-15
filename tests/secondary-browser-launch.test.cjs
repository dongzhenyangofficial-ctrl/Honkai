'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const options=require('../src/browser-options.cjs');
const {initialBounds,finalBounds,verifyInitialAndResize,startupFailureRecord,matchesStartupFailure}=require('../src/secondary-browser-launch.cjs');
const {parseArgs,isCloudHomeUrl,cleanupOwnIdleHost}=require('../scripts/open-cloud-secondary.cjs');
const monitor={device:'\\\\.\\DISPLAY1',scalePercent:200,work:{x:-2880,y:-141,width:2880,height:1704}};
const calibration={monitorDevice:monitor.device,scalePercent:monitor.scalePercent,work:monitor.work,
  initialBounds:{x:-1360,y:0,width:800,height:600},finalBounds:{x:-2856,y:-117,width:2560,height:1440}};
test('headless daily defaults and ordinary visible launch remain unchanged',()=>{
  assert.deepEqual(options({}),{channel:'chrome',headless:false,chromiumSandbox:true,viewport:null});
  assert.deepEqual(options({HONKAI_BACKGROUND:'1'}),{channel:'chrome',headless:true,chromiumSandbox:true,viewport:{width:1440,height:900}});
});
test('secondary bounds are initial Chrome process arguments and keep native viewport',()=>{
  const actual=options({HONKAI_SECONDARY_BOUNDS:JSON.stringify(initialBounds(monitor,calibration))});
  assert.deepEqual(actual.args,['--window-position=-1360,0','--window-size=800,600','--hide-crash-restore-bubble']);
  assert.equal(actual.viewport,null);assert.equal(actual.headless,false);assert.equal(actual.chromiumSandbox,true);
});

test('crash restore suppression is limited to the dedicated secondary launch and requests no tab restoration',()=>{
  const ordinary=options({BROWSER_CHANNEL:'chrome',HONKAI_BACKGROUND:'0'});
  const daily=options({BROWSER_CHANNEL:'chrome',HONKAI_BACKGROUND:'1'});
  assert.equal(ordinary.args,undefined);assert.equal(daily.args,undefined);
  const secondary=options({HONKAI_SECONDARY_BOUNDS:JSON.stringify({x:2800,y:100,width:800,height:600})});
  assert.equal(secondary.args.filter(arg=>arg==='--hide-crash-restore-bubble').length,1);
  assert.equal(secondary.args.some(arg=>/restore-last-session|disable-session-crashed-bubble|user-data-dir/.test(arg)),false);
  assert.equal(secondary.ignoreDefaultArgs,undefined);
});
test('headless conflict and unsafe or nonnumeric bounds stop before Chrome starts',()=>{
  assert.throws(()=>options({HONKAI_BACKGROUND:'1',HONKAI_SECONDARY_BOUNDS:'{}'}),/HEADED/);
  for(const bounds of [{x:'-1360',y:0,width:800,height:600},{x:0,y:0,width:1,height:600},{x:0,y:0,width:800,height:9000},{}])
    assert.throws(()=>options({HONKAI_SECONDARY_BOUNDS:JSON.stringify(bounds)}),/INVALID/);
});
test('display change requires calibration, rather than falling back to primary',()=>{
  assert.deepEqual(initialBounds(monitor,calibration),{x:-1360,y:0,width:800,height:600});
  for(const work of [{...monitor.work,x:0},{...monitor.work,width:1920},{...monitor.work,y:0}])
    assert.throws(()=>initialBounds({...monitor,work},calibration),/CALIBRATION/);
  assert.throws(()=>initialBounds({...monitor,scalePercent:150},calibration),/CALIBRATION/);
  assert.deepEqual(finalBounds(monitor,calibration),{x:-2856,y:-117,width:2560,height:1440});
});
test('CLI defaults to read-only plan and rejects unknown modes',()=>{
  assert.deepEqual(parseArgs([]),{launch:false});
  assert.deepEqual(parseArgs(['--launch','--monitor','DISPLAY1']),{launch:true,monitor:'DISPLAY1'});
  assert.throws(()=>parseArgs(['--reuse-current']),/Unknown/);
});
test('cloud homepage accepts its observed hash route but rejects other origins and routes',()=>{
  for(const url of ['https://sr.mihoyo.com/cloud/','https://sr.mihoyo.com/cloud/#/'])assert.equal(isCloudHomeUrl(url),true);
  for(const url of ['http://sr.mihoyo.com/cloud/','https://sr.mihoyo.com.evil.test/cloud/',
    'https://sr.mihoyo.com/cloud/#/game','https://sr.mihoyo.com/cloud/?token=abc','not a url'])assert.equal(isCloudHomeUrl(url),false);
});
test('failure cleanup closes only this launch and preserves other or active hosts',async()=>{
  for(const status of [{secondaryLaunchId:'other'},{secondaryLaunchId:'this',active:{}},
    {secondaryLaunchId:'this',last:{}},{secondaryLaunchId:'this',url:'https://sr.mihoyo.com/cloud/#/game'}]){
    const commands=[];await cleanupOwnIdleHost('this',async command=>{commands.push(command);return status;});
    assert.deepEqual(commands,['status']);
  }
  const commands=[];
  assert.equal(await cleanupOwnIdleHost('this',async (command,env,timeout,id)=>{commands.push(command);
    if(command==='close')assert.equal(id,'this');
    return {secondaryLaunchId:'this',active:null,last:null,url:'https://sr.mihoyo.com/cloud/#/'};}),'own-idle-homepage-closed');
  assert.deepEqual(commands,['status','close']);
});

function windowFixture(changes={}){
  return {id:20,processId:42,processPath:'C:\\Chrome\\chrome.exe',className:'Chrome_WidgetWin_1',title:'about:blank',
    visible:true,minimized:false,maximized:false,rect:{x:2800,y:100,width:800,height:600},...changes};
}
function readinessFixture(snapshots){
  const monitors=[{device:'primary',primary:true,scalePercent:100,work:{x:0,y:0,width:2560,height:1440}},
    {device:'virtual',primary:false,scalePercent:150,work:{x:2560,y:0,width:2880,height:1728}}];
  const original=windowFixture({id:10,processId:11,title:'work',rect:{x:0,y:0,width:2560,height:1400}});
  const plan={id:'this-launch',profile:'dedicated-profile',before:{monitors,windows:[original]},monitorDevice:'virtual',
    targetRect:{x:2584,y:24,width:1920,height:1080},evidencePath:'offline-plan.json'};
  const calls=[],saved=[];let time=1000,index=0;
  const snapshot=(windows,profileProcessIds=[42])=>({monitors,windows:[original,...windows],profileProcessIds});
  const deps={now:()=>time,wait:async ms=>{calls.push(['wait',ms]);time+=ms;},readyMs:200,pollMs:100,
    write:async(_,data)=>saved.push(JSON.parse(data)),query:async(action,args)=>{
      calls.push([action,args]);
      if(action==='snapshot')return structuredClone(snapshots({snapshot,original,monitors,index:index++}));
      assert.equal(action,'place');assert.equal(saved.at(-1).status,'initial-window-ready');
      return snapshot([windowFixture({rect:{...plan.targetRect}})]);
    }};
  return {plan,deps,calls,saved};
}

test('a delayed zero-to-one window is recorded before validation and resized only after readiness',async()=>{
  const f=readinessFixture(({snapshot,index})=>snapshot(index===0?[]:[windowFixture()]));
  const result=await verifyInitialAndResize(f.plan,f.deps);
  assert.equal(result.status,'initial-window-verified');assert.equal(result.enumerations.length,2);
  assert.deepEqual(result.enumerations.map(entry=>entry.candidateCount),[0,1]);
  assert.equal(f.saved[0].status,'awaiting-initial-window');assert.equal(f.saved[0].first.windows.length,1);
  assert.equal(result.ready.windows.length,2);assert.equal(result.initialLayout.monitorDevice,'virtual');
  assert.equal(f.calls.filter(call=>call[0]==='place').length,1);
});

test('a zero-window timeout has every enumeration and a clear failure without resizing',async()=>{
  const f=readinessFixture(({snapshot})=>snapshot([]));
  await assert.rejects(verifyInitialAndResize(f.plan,f.deps),error=>error.code==='SECONDARY_INITIAL_WINDOW_TIMEOUT'&&error.evidencePath===f.plan.evidencePath);
  const failed=f.saved.at(-1);
  assert.equal(failed.status,'initial-window-failed');assert.equal(failed.errorCode,'SECONDARY_INITIAL_WINDOW_TIMEOUT');
  assert.equal(failed.enumerations.length,3);assert.deepEqual(failed.enumerations.map(entry=>entry.elapsedMs),[0,100,200]);
  assert.equal(f.calls.some(call=>call[0]==='place'),false);
});

function auxiliaryFixture(changes={}){
  return windowFixture({id:21,title:'',rect:{x:3000,y:200,width:247,height:95},...changes});
}

test('a blank main and same-process small auxiliary wait for actual disappearance before resizing',async()=>{
  const f=readinessFixture(({snapshot,index})=>snapshot(index===0?
    [auxiliaryFixture(),windowFixture({title:'about:blank - Google Chrome'})]:[windowFixture()]));
  const result=await verifyInitialAndResize(f.plan,f.deps);
  assert.deepEqual(result.enumerations.map(entry=>entry.candidateCount),[2,1]);
  assert.equal(result.enumerations[0].waitingFor,'auxiliary-window-disappearance');
  assert.equal(result.enumerations[0].mainWindowId,20);
  assert.deepEqual(result.enumerations[0].auxiliaryWindowIds,[21]);
  assert.equal(result.ready.windows.length,2);
  assert.deepEqual(f.calls.map(call=>call[0]),['snapshot','wait','snapshot','place']);
  assert.equal(f.saved.find(entry=>entry.status==='initial-window-ready').enumerations.length,2);
});

test('an auxiliary that persists times out with all windows recorded and no placement',async()=>{
  const f=readinessFixture(({snapshot})=>snapshot([windowFixture(),auxiliaryFixture()]));
  await assert.rejects(verifyInitialAndResize(f.plan,f.deps),/SECONDARY_AUXILIARY_WINDOW_TIMEOUT/);
  const failed=f.saved.at(-1);
  assert.equal(failed.errorCode,'SECONDARY_AUXILIARY_WINDOW_TIMEOUT');
  assert.deepEqual(failed.enumerations.map(entry=>entry.elapsedMs),[0,100,200]);
  assert.equal(failed.enumerations.every(entry=>entry.snapshot.windows.length===3),true);
  assert.equal(f.calls.some(call=>call[0]==='place'),false);
});

test('transient waiting rejects unrelated, misplaced, ineligible or nonblank extra windows immediately',async()=>{
  const cases=[
    [auxiliaryFixture({processId:43}),'NEW_WINDOW_AMBIGUOUS'],
    [auxiliaryFixture({processPath:'C:\\Other\\chrome.exe'}),'NEW_WINDOW_AMBIGUOUS'],
    [auxiliaryFixture({title:'Restore pages'}),'NEW_WINDOW_AMBIGUOUS'],
    [auxiliaryFixture({rect:{x:3000,y:200,width:321,height:95}}),'NEW_WINDOW_AMBIGUOUS'],
    [auxiliaryFixture({rect:{x:3000,y:200,width:247,height:161}}),'NEW_WINDOW_AMBIGUOUS'],
    [auxiliaryFixture({maximized:true}),'NEW_WINDOW_AMBIGUOUS'],
    [auxiliaryFixture({minimized:true}),'NEW_WINDOW_AMBIGUOUS'],
    [auxiliaryFixture({rect:{x:100,y:200,width:247,height:95}}),'NEW_WINDOW_OUTSIDE_SECONDARY'],
    [auxiliaryFixture({rect:{x:5350,y:200,width:247,height:95}}),'NEW_WINDOW_OUTSIDE_SECONDARY'],
  ];
  for(const [extra,code] of cases){
    const f=readinessFixture(({snapshot})=>snapshot([windowFixture(),extra],[42,43]));
    await assert.rejects(verifyInitialAndResize(f.plan,f.deps));
    assert.equal(f.saved.at(-1).errorCode,code);
    assert.deepEqual(f.calls.map(call=>call[0]),['snapshot']);
  }
  for(const windows of [
    [windowFixture({title:'New Tab'}),auxiliaryFixture()],
    [windowFixture({rect:{x:100,y:100,width:800,height:600}}),auxiliaryFixture()],
    [windowFixture(),auxiliaryFixture(),auxiliaryFixture({id:22})],
  ]){
    const f=readinessFixture(({snapshot})=>snapshot(windows));
    await assert.rejects(verifyInitialAndResize(f.plan,f.deps));
    assert.deepEqual(f.calls.map(call=>call[0]),['snapshot']);
  }
});

test('each transient enumeration rechecks the original windows and the selected main identity',async()=>{
  const cases=[
    [result=>{result.windows[0].rect.x=1;},'ORIGINAL_WINDOW_CHANGED'],
    [result=>{result.windows[0].minimized=true;},'ORIGINAL_WINDOW_CHANGED'],
    [result=>{result.windows[0].visible=false;},'ORIGINAL_WINDOW_CHANGED'],
    [result=>{result.windows[0].processId=12;},'ORIGINAL_WINDOW_IDENTITY_CHANGED'],
    [result=>{result.windows[0].processPath='C:\\Other\\chrome.exe';},'ORIGINAL_WINDOW_IDENTITY_CHANGED'],
    [result=>{result.windows.splice(0,1);},'ORIGINAL_WINDOW_MISSING'],
    [result=>{result.windows[1].id=22;},'SECONDARY_INITIAL_WINDOW_IDENTITY_CHANGED'],
    [result=>{result.windows[1].title='A page';},'SECONDARY_INITIAL_WINDOW_IDENTITY_CHANGED'],
    [result=>{result.windows.splice(1,1);},'SECONDARY_INITIAL_WINDOW_IDENTITY_CHANGED'],
  ];
  for(const [change,code] of cases){
    const f=readinessFixture(({snapshot,index})=>{
      const result=structuredClone(snapshot(index===0?[windowFixture(),auxiliaryFixture()]:[windowFixture()]));
      if(index>0)change(result);
      return result;
    });
    await assert.rejects(verifyInitialAndResize(f.plan,f.deps));
    assert.equal(f.saved.at(-1).errorCode,code);
    assert.deepEqual(f.calls.map(call=>call[0]),['snapshot','wait','snapshot']);
  }
});

test('multiple, wrong-profile, primary/outside and changed-work-window snapshots reject without waiting or moving',async()=>{
  const cases=[
    [({snapshot})=>snapshot([windowFixture(),windowFixture({id:21,processId:43})],[42,43]),'NEW_WINDOW_AMBIGUOUS'],
    [({snapshot})=>snapshot([windowFixture()],[99]),'NEW_WINDOW_PROFILE_MISMATCH'],
    [({snapshot})=>snapshot([windowFixture({rect:{x:100,y:100,width:800,height:600}})]),'NEW_WINDOW_OUTSIDE_SECONDARY'],
    [({snapshot})=>snapshot([windowFixture({rect:{x:2500,y:100,width:800,height:600}})]),'NEW_WINDOW_OUTSIDE_SECONDARY'],
    [({snapshot})=>snapshot([windowFixture({minimized:true})]),'NEW_WINDOW_AMBIGUOUS'],
    [({snapshot,original})=>{const result=snapshot([]);result.windows[0]={...original,rect:{...original.rect,x:1}};return result;},'ORIGINAL_WINDOW_CHANGED'],
  ];
  for(const [create,code] of cases){
    const f=readinessFixture(create);await assert.rejects(verifyInitialAndResize(f.plan,f.deps));
    assert.equal(f.saved.at(-1).errorCode,code);assert.equal(f.saved[0].enumerations.length,1);
    assert.equal(f.calls.some(call=>['place','wait'].includes(call[0])),false);
  }
});

test('startup failure records expose a safe code and match only this fresh child launch',()=>{
  const fresh={pid:52,secondaryLaunchId:'this',startedAt:'2026-10-14T01:00:00.000Z',failedAt:'2026-10-14T01:00:01.000Z',evidencePath:'plan.json'};
  const error=Object.assign(Error('raw token=must-not-be-propagated'),{code:'NEW_WINDOW_AMBIGUOUS'});
  const record=startupFailureRecord(error,fresh),expected={pid:52,secondaryLaunchId:'this',startedAt:Date.parse(fresh.startedAt)};
  assert.equal(record.errorCode,'NEW_WINDOW_AMBIGUOUS');assert.equal(JSON.stringify(record).includes('token='),false);
  assert.equal(matchesStartupFailure(record,expected),true);
  for(const change of [{pid:53},{secondaryLaunchId:'other'},{startedAt:'2026-10-14T00:59:00.000Z'},
    {failedAt:'2026-10-14T00:59:59.000Z'},{errorCode:'raw secret'},{kind:'other'}])assert.equal(matchesStartupFailure({...record,...change},expected),false);
});
