'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const vm=require('node:vm');
const {createHandler}=require('../src/secondary-game-control.cjs');

function fixture(options={}) {
  const calls=[],viewport=[1267,627];
  const snapshot={origin:'https://sr.mihoyo.com',viewport,focus:true,visibility:'visible',targetVisible:true,cloudInterrupted:false,cloudInterruption:null,
    targetRect:{left:0,top:0,right:1267,bottom:627},hasLock:false,lockedMatches:false,devicePixelRatio:2};
  const page=new EventEmitter(),frame={};
  let cameraState='unprepared',owner='launch',cameraCount=0,sessionCount=0,witness=[],cameraCapability;
  const cdp={send:async(method,params)=>{
    calls.push(['cdp',method,params]);
    if(method==='Input.dispatchMouseEvent')witness=[{trusted:options.untrusted!==true,x:params.x,y:params.y,buttons:0,unlocked:!snapshot.hasLock}];
    return {};
  },detach:async()=>{calls.push(['detach']);}};
  page.isClosed=()=>false;page.mainFrame=()=>frame;
  page.context=()=>({newCDPSession:async target=>{assert.equal(target,page);sessionCount++;return cdp;}});
  page.evaluate=async(fn,arg)=>{
    const text=fn.toString();
    if(text.includes('const element = document.querySelector')) {
      calls.push(['diagnostics']);options.onRead?.(snapshot,adapter,page);
      return structuredClone(snapshot);
    }
    if(text.includes('probe.listener=e=>')) {calls.push(['witness-install']);witness=[];return;}
    if(text.includes('window[key]?.events'))return structuredClone(witness);
    if(text.includes('document.removeEventListener')){calls.push(['witness-remove']);return;}
    calls.push(['focus']);options.onFocus?.(adapter,page);
  };
  page.keyboard={down:async key=>{calls.push(['down',key]);if(options.downError)throw Error('down failed');},
    up:async key=>{calls.push(['up',key]);if(options.upError)throw Error('up failed');}};
  page.screenshot=async params=>{calls.push(['screenshot',params]);const png=Buffer.alloc(24);Buffer.from('89504e470d0a1a0a','hex').copy(png);png.writeUInt32BE(1,16);png.writeUInt32BE(1,20);return png;};
  const camera={
    arm:async()=>{calls.push(['arm']);cameraState='armed';return {state:cameraState};},
    prepare:async params=>{calls.push(['prepare',params]);if(options.prepareError)throw Error('lock rejected');cameraState='ready';snapshot.hasLock=true;snapshot.lockedMatches=true;return {state:cameraState};},
    turn:async params=>{calls.push(['turn',params]);if(options.turnError)throw options.turnError;
      if(options.turnViaCapability)await cameraCapability.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:300,y:300,button:'none',buttons:0});
      return {state:cameraState};},
    planTurn:params=>{calls.push(['planTurn',params]);return {withinViewport:true};},
    release:async()=>{calls.push(['release']);cameraState='unprepared';snapshot.hasLock=false;snapshot.lockedMatches=false;if(options.releaseError)throw Error('release failed');return {released:true};},
    getState:()=>({state:cameraState}),getTrace:()=>{calls.push(['trace',cameraState]);return [{state:cameraState,evidence:'before cleanup'}];}};
  const adapter={page,epoch:'epoch'};
  const dependencies={getLaunchId:()=>owner,loadCamera:async()=>({createCameraController:(capability,config)=>{
    cameraCapability=capability;cameraCount++;assert.equal(config.expectedOrigin,'https://sr.mihoyo.com');assert.deepEqual(config.viewport,viewport);return camera;
  }}),wait:async ms=>{calls.push(['wait',ms]);options.onWait?.(snapshot);if(options.waitError)throw Error('wait failed');}};
  if(!options.realCapture)dependencies.capture=async(_,observation)=>{calls.push(['capture']);options.onCapture?.(snapshot);if(options.captureError)throw Error('capture failed');return {screenshot:'offline.png',pixels:[...observation.viewport],scale:'css'};};
  const handle=createHandler(dependencies);
  const request=(operation,extra={})=>handle(adapter,{action:'secondary_control',operation,secondaryLaunchId:'launch',epoch:'epoch',
    ...(['diagnostics','capture','release'].includes(operation)?{}:{expectedViewport:[...viewport]}),...extra});
  return {calls,snapshot,page,adapter,options,request,handle,setOwner:value=>{owner=value;},counts:()=>({cameraCount,sessionCount}),frame};
}
const inputs=f=>f.calls.filter(c=>['down','up','cdp','prepare','arm','turn','release'].includes(c[0]));

test('wrong host/epoch and invalid operations or keys fail without browser calls',async()=>{
  for(const extra of [{secondaryLaunchId:'other'},{epoch:'other'},{operation:'evaluate'},{key:'f'},{key:'w',holdMs:3001},{key:'m',holdMs:1001},{key:'w',script:'evil'}]){
    const f=fixture();await assert.rejects(f.request('key',{key:'w',...extra}));assert.deepEqual(f.calls,[]);
  }
});
test('origin, viewport, focus and target preconditions prevent input',async()=>{
  for(const change of [{origin:'https://other.test'},{viewport:[800,600]},{focus:false},{visibility:'hidden'},{targetVisible:false}]){
    const f=fixture();Object.assign(f.snapshot,change);const result=await f.request('key',{key:'w'});
    assert.equal(result.ok,false);assert.deepEqual(inputs(f),[]);
  }
});

test('visible cloud interruption rejects keys and camera operations without submitting new input',async()=>{
  for(const operation of ['key','arm','anchor','prepare','planTurn','turn']){
    const f=fixture();
    if(['anchor','planTurn','turn'].includes(operation))await f.request(operation==='anchor'?'arm':'prepare');
    Object.assign(f.snapshot,{cloudInterrupted:true,cloudInterruption:{source:'visible-cloud-dialog',exitAvailable:true,errorCode:-1022}});
    f.calls.length=0;
    const extra=operation==='key'?{key:'w'}:operation==='anchor'?{x:300,y:300}:['planTurn','turn'].includes(operation)?{dx:80}:{};
    const result=await f.request(operation,extra);
    assert.equal(result.ok,false);assert.equal(result.error,'SECONDARY_CLOUD_INTERRUPTED');
    assert.equal(f.calls.some(call=>['down','cdp','arm','prepare','planTurn','turn'].includes(call[0])),false);
    assert.equal(result.diagnostics.cloudInterrupted,true);
  }
});

test('capture, diagnostics and release remain available while the cloud dialog is interrupted',async()=>{
  const f=fixture();await f.request('prepare');f.snapshot.cloudInterrupted=true;f.calls.length=0;
  assert.equal((await f.request('diagnostics')).ok,true);
  assert.equal((await f.request('capture')).ok,true);
  assert.equal(f.calls.some(call=>['down','cdp','arm','prepare','turn'].includes(call[0])),false);
  const result=await f.request('release');assert.equal(result.ok,true);
  assert.equal(f.calls.filter(call=>call[0]==='release').length,1);
});

test('interruption arriving during focus is rejected before a game key is held',async()=>{
  const f=fixture({onFocus:()=>{f.snapshot.cloudInterrupted=true;}});
  const result=await f.request('key',{key:'w'});
  assert.equal(result.error,'SECONDARY_CLOUD_INTERRUPTED');
  assert.equal(f.calls.some(call=>call[0]==='down'),false);
});

test('an interruption appearing inside a camera operation blocks its CDP mouse submission',async()=>{
  const f=fixture({turnViaCapability:true,onRead:snapshot=>{
    if(f.calls.some(call=>call[0]==='turn'))snapshot.cloudInterrupted=true;
  }});
  await f.request('prepare');f.calls.length=0;
  const result=await f.request('turn',{dx:80});
  assert.equal(result.error,'SECONDARY_CLOUD_INTERRUPTED');
  assert.equal(f.calls.some(call=>call[0]==='cdp'),false);
  assert.equal(f.calls.filter(call=>call[0]==='release').length,1);
});

test('normal world and phone observations still permit bounded key and turn operations',async()=>{
  for(const activeClass of ['game-player__event-layer','game-phone-menu']){
    const f=fixture();f.snapshot.activeClass=activeClass;
    assert.equal((await f.request('key',{key:'Escape'})).ok,true);
    assert.equal((await f.request('prepare')).ok,true);
    assert.equal((await f.request('turn',{dx:80})).ok,true);
  }
});

function domDiagnosticsFixture(dialogs=[]){
  const box={left:0,top:0,right:1267,bottom:627,width:1267,height:627};
  const node=({text='',display='block',visibility='visible',opacity='1',offscreen=false,buttons=[]}={})=>({
    innerText:text,textContent:text,style:{display,visibility,opacity},
    getClientRects:()=>display==='none'?[]:[{}],
    getBoundingClientRect:()=>offscreen?{left:1400,top:0,right:1600,bottom:200,width:200,height:200}:box,
    querySelectorAll:()=>buttons.map(button=>node(typeof button==='string'?{text:button}:button))});
  const target=node(),modalNodes=dialogs.map(node),page=new EventEmitter();
  const context={document:{querySelector:()=>target,querySelectorAll:selector=>{
    assert.equal(selector,'.van-dialog,[role="dialog"],dialog');return modalNodes;
  },hasFocus:()=>true,visibilityState:'visible',pointerLockElement:null,activeElement:{tagName:'DIV',className:'game-player__event-layer'},
    get body(){throw Error('Balance and time labels must not be read');}},
    location:{origin:'https://sr.mihoyo.com'},innerWidth:1267,innerHeight:627,devicePixelRatio:2,
    getComputedStyle:element=>element.style};
  page.evaluate=async(fn,arg)=>vm.runInNewContext('('+fn.toString()+')('+JSON.stringify(arg)+')',context);
  page.isClosed=()=>false;page.mainFrame=()=>({});
  const handle=createHandler({getLaunchId:()=> 'launch'});
  return ()=>handle({page,epoch:'epoch'},{action:'secondary_control',operation:'diagnostics',secondaryLaunchId:'launch',epoch:'epoch'});
}

test('readPage detects only a visible platform interruption dialog with its visible exit action',async()=>{
  const text='连接中断\n因您长时间未操作游戏，已中断连接\n错误码：-1022\n退出游戏';
  const observed=await domDiagnosticsFixture([{text,buttons:['退出游戏']}])();
  assert.equal(observed.ok,true);assert.equal(observed.diagnostics.cloudInterrupted,true);
  assert.equal(observed.diagnostics.cloudInterruption.errorCode,-1022);
  for(const dialogs of [[],[{text,display:'none',buttons:['退出游戏']}],
    [{text,visibility:'hidden',buttons:['退出游戏']}],[{text,opacity:'0',buttons:['退出游戏']}],
    [{text,offscreen:true,buttons:['退出游戏']}],[{text,buttons:[{text:'退出游戏',display:'none'}]}],
    [{text:'是否确认退出游戏\n继续游戏\n退出游戏',buttons:['继续游戏','退出游戏']}],
    [{text:'游戏菜单\n队伍\n角色\n退出游戏',buttons:['退出游戏']}],[{text,buttons:['重试']}]] ){
    const result=await domDiagnosticsFixture(dialogs)();
    assert.equal(result.ok,true);assert.equal(result.diagnostics.cloudInterrupted,false);
    assert.equal(result.diagnostics.cloudInterruption,null);
  }
});
test('diagnostics and capture remain read-only even when capture fails',async()=>{
  const f=fixture();await f.request('prepare');f.calls.length=0;f.options.captureError=true;
  const result=await f.request('capture');assert.equal(result.ok,false);assert.deepEqual(inputs(f),[]);
  const observed=await f.request('diagnostics');assert.equal(observed.camera.state,'ready');
});
test('camera instance and its CDP session persist across queued requests',async()=>{
  const f=fixture();await f.request('arm');await f.request('prepare',{activate:true});await f.request('turn',{dx:80});await f.request('turn',{dx:-80});
  assert.deepEqual(f.counts(),{cameraCount:1,sessionCount:1});
  assert.deepEqual(f.calls.filter(c=>c[0]==='prepare')[0][1],{activate:true});
  const release=await f.request('release');assert.equal(release.ok,true);
  await f.request('prepare');assert.deepEqual(f.counts(),{cameraCount:2,sessionCount:2});
});
test('camera failure best-effort releases and detaches without retrying turn',async()=>{
  const f=fixture({turnError:Error('transport failed'),releaseError:true});await f.request('prepare');f.calls.length=0;
  const result=await f.request('turn',{dx:80});assert.equal(result.ok,false);assert.equal(result.cleanup.releaseError,'release failed');
  assert.equal(f.calls.filter(c=>c[0]==='turn').length,1);assert.equal(f.calls.filter(c=>c[0]==='release').length,1);
  assert.equal(f.calls.filter(c=>c[0]==='detach').length,1);assert.ok(result.frame);
  assert.deepEqual(result.cameraTrace,[{state:'ready',evidence:'before cleanup'}]);
  assert.ok(f.calls.findIndex(c=>c[0]==='trace')<f.calls.findIndex(c=>c[0]==='release'));
  const next=await f.request('turn',{dx:80});assert.match(next.error,/NOT_PREPARED/);
});
test('viewport boundary rejection preserves controller and verified coordinates',async()=>{
  const f=fixture({turnError:Object.assign(Error('boundary'),{code:'VIEWPORT_BOUNDARY'})});await f.request('prepare');f.calls.length=0;
  const result=await f.request('turn',{dx:80});assert.equal(result.ok,false);assert.equal(f.calls.some(c=>c[0]==='release'||c[0]==='detach'),false);
  assert.equal((await f.request('diagnostics')).camera.state,'ready');
});
test('all permitted short keys release, including after a failed down or wait',async()=>{
  for(const key of ['w','a','s','d','m','Escape','1','2','3','4']){
    const f=fixture();assert.equal((await f.request('key',{key,holdMs:80})).ok,true);
    assert.deepEqual(f.calls.filter(c=>['down','up'].includes(c[0])),[['down',key],['up',key]]);
  }
  for(const options of [{downError:true},{waitError:true}]){
    const f=fixture(options);assert.equal((await f.request('key',{key:'w'})).ok,false);
    assert.equal(f.calls.filter(c=>c[0]==='up').length,1);
  }
});
test('finite WASD can hold for at most 3000ms and always releases without repeating',async()=>{
  for(const key of ['w','a','s','d']){
    const f=fixture();const result=await f.request('key',{key,holdMs:3000});
    assert.equal(result.ok,true);assert.equal(result.control.holdMs,3000);
    assert.deepEqual(f.calls.filter(c=>['down','wait','up'].includes(c[0])),[['down',key],['wait',3000],['up',key]]);
  }
  const interrupted=fixture({waitError:true});
  assert.equal((await interrupted.request('key',{key:'w',holdMs:3000})).ok,false);
  assert.deepEqual(interrupted.calls.filter(c=>['down','up'].includes(c[0])),[['down','w'],['up','w']]);
});
test('known failed key release blocks further input until release succeeds',async()=>{
  const f=fixture({upError:true});const failed=await f.request('key',{key:'w'});assert.equal(failed.ok,false);
  f.calls.length=0;const next=await f.request('key',{key:'d'});assert.match(next.error,/RELEASE_UNCONFIRMED/);
  assert.equal(f.calls.some(c=>c[0]==='down'),false);
  f.options.upError=false;assert.equal((await f.request('release')).ok,true);
  assert.equal((await f.request('key',{key:'d'})).ok,true);
});
test('identity or navigation changes during focus stop before key down',async()=>{
  for(const onFocus of [(adapter)=>{adapter.epoch='changed';},(adapter,page)=>page.emit('framenavigated',page.mainFrame())]){
    const f=fixture({onFocus});assert.equal((await f.request('key',{key:'w'})).ok,false);
    assert.equal(f.calls.some(c=>c[0]==='down'),false);
  }
});
test('navigation invalidates old camera until explicit release; focus loss after key still releases',async()=>{
  const f=fixture();await f.request('prepare');f.page.emit('framenavigated',f.frame);f.calls.length=0;
  assert.equal((await f.request('turn',{dx:20})).ok,false);assert.equal(f.calls.some(c=>c[0]==='turn'),false);
  await f.request('release');assert.equal((await f.request('prepare')).ok,true);
  const key=fixture({onWait:s=>{s.focus=false;}});assert.equal((await key.request('key',{key:'w'})).ok,false);
  assert.ok(key.calls.some(c=>c[0]==='up'));
});
test('anchor requires arm and unlocked target; only one trusted buttons-zero move is accepted',async()=>{
  const f=fixture();assert.equal((await f.request('anchor',{x:300,y:300})).ok,false);
  await f.request('arm');f.calls.length=0;
  const result=await f.request('anchor',{x:300,y:300});assert.equal(result.ok,true);assert.equal(result.control.unlockedOriginObserved,true);
  assert.deepEqual(f.calls.filter(c=>c[0]==='cdp'),[['cdp','Input.dispatchMouseEvent',{type:'mouseMoved',x:300,y:300,button:'none',buttons:0}]]);
  assert.ok(f.calls.some(c=>c[0]==='witness-remove'));
  for(const change of [{hasLock:true},{targetRect:{left:500,top:0,right:1267,bottom:627}}]){
    const blocked=fixture();await blocked.request('arm');Object.assign(blocked.snapshot,change);blocked.calls.length=0;
    assert.equal((await blocked.request('anchor',{x:300,y:300})).ok,false);assert.equal(blocked.calls.some(c=>c[0]==='cdp'),false);
  }
});
test('anchor rejects untrusted movement and removes its temporary listener',async()=>{
  const f=fixture({untrusted:true});await f.request('arm');const result=await f.request('anchor',{x:300,y:300});
  assert.match(result.error,/EVENT_NOT_CONFIRMED/);assert.ok(f.calls.some(c=>c[0]==='witness-remove'));
});
test('default screenshot captures CSS pixels and rejects an inconsistent PNG size',async()=>{
  const f=fixture({realCapture:true});const result=await f.request('capture');assert.match(result.error,/SCREENSHOT_SIZE_CHANGED/);
  assert.deepEqual(f.calls.find(c=>c[0]==='screenshot')[1],{type:'png',scale:'css'});assert.deepEqual(inputs(f),[]);
});

test('scoped turn prepares, checks a finite turn and releases before any capture or caller return',async()=>{
  const f=fixture();
  const result=await f.request('turnScoped',{dx:-100,dy:0,steps:5});
  assert.equal(result.ok,true);assert.equal(result.scoped.status,'input_returned_unreviewed');
  assert.equal(result.scoped.released,true);assert.equal(result.scopedCleanup.release.released,true);
  assert.equal(result.diagnostics.hasLock,false);assert.equal(result.camera,null);
  assert.deepEqual(f.calls.filter(c=>['prepare','turn','release','detach','capture'].includes(c[0])),[
    ['prepare',{activate:true}],['turn',{dx:-100,dy:0,steps:5}],['release'],['detach'],['capture']]);
  assert.equal((await f.request('turnScoped',{dx:100,steps:5})).ok,true);
  assert.deepEqual(f.counts(),{cameraCount:2,sessionCount:2});
  assert.equal((await f.request('diagnostics')).camera,null);
});

test('scoped turn preserves external-event guards and finally releases on preparation or movement failure',async()=>{
  for(const options of [{prepareError:true},{turnError:Error('Mouse event history missing or reset; prepare required')},
    {turnError:Object.assign(Error('boundary'),{code:'VIEWPORT_BOUNDARY'})}]){
    const f=fixture(options),result=await f.request('turnScoped',{dx:80});
    assert.equal(result.ok,false);assert.equal(result.scoped.status,'failed');
    assert.equal(result.scoped.released,true);assert.equal(result.diagnostics.hasLock,false);
    assert.equal(f.calls.filter(c=>c[0]==='prepare').length,1);
    assert.equal(f.calls.filter(c=>c[0]==='turn').length,options.prepareError?0:1);
    assert.equal(f.calls.filter(c=>c[0]==='release').length,1);
    assert.equal(f.calls.filter(c=>c[0]==='detach').length,1);
    assert.ok(f.calls.findIndex(c=>c[0]==='release')<f.calls.findIndex(c=>c[0]==='capture'));
    assert.ok(result.cameraTrace);
  }
});

test('scoped release failure is explicit and capture failure never leaves a successfully held lock',async()=>{
  const f=fixture({releaseError:true}),failed=await f.request('turnScoped',{dx:80});
  assert.equal(failed.ok,false);assert.equal(failed.error,'SECONDARY_SCOPED_RELEASE_UNCONFIRMED');
  assert.equal(failed.scopedCleanup.releaseError,'release failed');assert.equal(failed.scoped.status,'release_failed');
  assert.equal(f.calls.filter(c=>c[0]==='turn').length,1);
  const capture=fixture({captureError:true}),result=await capture.request('turnScoped',{dx:80});
  assert.equal(result.ok,false);assert.equal(result.error,'capture failed');assert.equal(result.scoped.released,true);
  assert.equal(capture.snapshot.hasLock,false);assert.equal(capture.calls.filter(c=>c[0]==='release').length,1);
});

test('scoped turns keep ownership, viewport and cloud interruption gates and reject caller batching fields',async()=>{
  for(const change of [{origin:'https://other.test'},{viewport:[800,600]},{cloudInterrupted:true},{targetVisible:false}]){
    const f=fixture();Object.assign(f.snapshot,change);const result=await f.request('turnScoped',{dx:80});
    assert.equal(result.ok,false);assert.equal(f.calls.some(c=>['prepare','turn'].includes(c[0])),false);
  }
  const f=fixture();await assert.rejects(f.request('turnScoped',{dx:80,activate:false}),/UNEXPECTED_PARAMETER/);
  assert.deepEqual(f.calls,[]);
});

test('scoped release observes a temporary SDK relock settling into an unlocked menu without issuing more input',async()=>{
  let releasedReads=0;
  const f=fixture({onRead:snapshot=>{
    if(f.calls.some(call=>call[0]==='release')){
      snapshot.hasLock=++releasedReads<=3;snapshot.lockedMatches=snapshot.hasLock;
      if(!snapshot.hasLock)snapshot.activeClass='game-phone-menu';
    }
  }});
  const result=await f.request('turnScoped',{dx:-100,steps:5});
  assert.equal(result.ok,true);assert.equal(result.releaseObservation.status,'stable_unlocked');
  assert.ok(result.releaseObservation.elapsedMs>=650);assert.ok(result.releaseObservation.elapsedMs<=1500);
  assert.ok(result.releaseObservation.stableUnlockedMs>=300);assert.equal(result.scoped.stableReleased,true);
  assert.equal(result.releaseObservation.samples[0].hasLock,true);assert.equal(result.releaseObservation.samples.at(-1).hasLock,false);
  assert.equal(result.diagnostics.activeClass,'game-phone-menu');
  assert.equal(f.calls.filter(c=>c[0]==='turn').length,1);assert.equal(f.calls.filter(c=>c[0]==='prepare').length,1);
  assert.equal(f.calls.filter(c=>c[0]==='release').length,1);assert.equal(f.calls.some(c=>c[0]==='down'),false);
  assert.ok(f.calls.findIndex(c=>c[0]==='capture')>f.calls.map(c=>c[0]).lastIndexOf('wait'));
});

test('a brief unlocked result or persistent SDK relock cannot satisfy the bounded release window',async()=>{
  for(const firstUnlocked of [false,true]){
    let releasedReads=0;
    const f=fixture({onRead:snapshot=>{
      if(f.calls.some(call=>call[0]==='release')){
        snapshot.hasLock=!(firstUnlocked&&releasedReads++===0);snapshot.lockedMatches=snapshot.hasLock;
      }
    }});
    const result=await f.request('turnScoped',{dx:80});
    assert.equal(result.ok,false);assert.equal(result.error,'SECONDARY_SCOPED_LOCK_NOT_STABLY_RELEASED');
    assert.equal(result.scopedCleanup.release.released,true);assert.equal(result.scoped.stableReleased,false);
    assert.equal(result.releaseObservation.status,'not_stably_unlocked');assert.equal(result.releaseObservation.elapsedMs,1500);
    assert.equal(result.releaseObservation.samples.length,16);
    assert.equal(f.calls.filter(c=>c[0]==='turn').length,1);assert.equal(f.calls.filter(c=>c[0]==='release').length,1);
    assert.equal(f.calls.some(c=>c[0]==='down'),false);
  }
});

test('a relock after stability but before returning the captured result still fails closed',async()=>{
  const f=fixture({onCapture:snapshot=>{snapshot.hasLock=true;snapshot.lockedMatches=true;}});
  const result=await f.request('turnScoped',{dx:80});
  assert.equal(result.ok,false);assert.equal(result.error,'SECONDARY_SCOPED_RELOCKED_AFTER_STABILITY');
  assert.equal(result.releaseObservation.status,'relocked_after_stability');assert.equal(result.scoped.stableReleased,false);
  assert.equal(f.calls.filter(c=>c[0]==='turn').length,1);assert.equal(f.calls.some(c=>c[0]==='down'),false);
});
