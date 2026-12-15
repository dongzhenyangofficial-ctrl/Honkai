import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createCameraController} from '../scripts/exploration-cua-camera.mjs';

function fixture(options = {}) {
  const viewport = options.viewport || [800,600];
  const calls = [];
  const listeners = new Set();
  const lockListeners = new Set();
  const eventListeners = new Map([['mousemove',listeners],['pointerlockchange',lockListeners],['mousedown',new Set()],['mouseup',new Set()]]);
  let mouse = {x:0,y:0};
  let frozenClient = null;
  let count = 0;
  function emit(type, values = {}) {
    if (type === 'pointerlockchange') frozenClient = document.pointerLockElement ? frozenClient || {...mouse} : null;
    const event = {type,isTrusted:true,clientX:mouse.x,clientY:mouse.y,movementX:0,movementY:0,buttons:0,...values};
    if (type !== 'pointerlockchange' && !document.pointerLockElement) mouse={x:event.clientX,y:event.clientY};
    for (const listener of eventListeners.get(type) || []) listener(event);
  }
  const document = {pointerLockElement:null,visibilityState:'visible',hasFocus:() => options.focus !== false,
    querySelector:selector => selector === '#game' ? element : null,
    exitPointerLock:() => {
      options.exitCount=(options.exitCount||0)+1;
      const finish=() => {document.pointerLockElement=null;emit('pointerlockchange');};
      if (options.redundantExit) emit('pointerlockchange');
      if (options.asyncExit) setTimeout(finish,1); else finish();
    },
    addEventListener:(type,listener) => eventListeners.get(type).add(listener),
    removeEventListener:(type,listener) => eventListeners.get(type).delete(listener)};
  const element = {getBoundingClientRect:() => options.rect || ({left:100,top:100,right:700,bottom:500}),
    getClientRects:() => [{}],focus:() => {options.focusCalled=true;},
    requestPointerLock:async () => {
      if (options.lockFailure) throw new Error('lock rejected');
      document.pointerLockElement=element;
      emit('pointerlockchange');
    }};
  const context = vm.createContext({document,window:{},location:{origin:'https://game.example'},
    innerWidth:viewport[0],innerHeight:viewport[1],setTimeout,clearTimeout,
    getComputedStyle:() => ({display:'block',visibility:'visible',opacity:'1'})});
  const cdp = {send:async (method,params) => {
    calls.push({method,params});
    if (method === 'Page.bringToFront') {options.focus=true;options.onBringToFront?.(context,document,element,emit);return {};}
    if (method === 'Runtime.evaluate') {
      try {
        const value=await vm.runInContext(params.expression,context);
        options.afterEvaluate?.(params.expression,context,document,element,emit);
        return {result:{value}};
      }
      catch (error) {return {exceptionDetails:{text:error.message}};}
    }
    if (method === 'Input.dispatchMouseEvent') {
      assert.equal(params.type,'mouseMoved');
      assert.equal(params.button,'none');
      assert.equal(params.buttons,0);
      count++;
      if (options.failInputAt === count) throw new Error('transport failed');
      const event = {isTrusted:options.trusted !== false,movementX:(params.x-mouse.x)*(options.movementScale ?? 1),
        movementY:params.y-mouse.y,
        clientX:options.freezeLockedClient && document.pointerLockElement ? frozenClient.x : params.x,
        clientY:options.freezeLockedClient && document.pointerLockElement ? frozenClient.y : params.y,buttons:0};
      mouse={x:params.x,y:params.y};
      emit('mousemove',event);
      if (options.afterInput) options.afterInput(count,context,document,emit);
      return {};
    }
    throw new Error('Unexpected CDP method: '+method);
  }};
  return {cdp,calls,context,document,element,listeners,eventListeners,emit,options,
    controller:createCameraController(cdp,{expectedOrigin:'https://game.example',selector:'#game',viewport})};
}

test('constructor and turn parameters reject without input', async () => {
  const f=fixture();
  for (const options of [null,{}, {expectedOrigin:'https://game.example/',selector:'#game',viewport:[800,600]},
    {expectedOrigin:'https://game.example',selector:'',viewport:[800,600]},
    {expectedOrigin:'https://game.example',selector:'#game',viewport:[0,600]}]) {
    assert.throws(() => createCameraController(f.cdp,options));
  }
  for (const options of [{dx:301},{dx:0},{dx:NaN},{dx:2.5},{dx:10,steps:0},{dx:10,steps:17}]) {
    await assert.rejects(f.controller.turn(options));
  }
  assert.equal(f.calls.length,0);
});

test('prepare focuses target, anchors unlocked, then turns both directions with no buttons', async () => {
  const f=fixture();
  const prepared=await f.controller.prepare();
  assert.deepEqual(prepared.position,{x:400,y:300});
  assert.equal(f.options.focusCalled,true);
  assert.equal(f.document.pointerLockElement,f.element);
  const right=await f.controller.turn({dx:120,steps:3});
  assert.deepEqual(right.position,{x:520,y:300});
  const left=await f.controller.turn({dx:-120,steps:3});
  assert.deepEqual(left.position,{x:400,y:300});
  assert.deepEqual(left.trace.steps.map(step=>step.actual.dx),[-40,-40,-40]);
  assert.equal(f.calls.some(call=>call.method.includes('Key')),false);
  const request=f.calls.find(call=>call.params?.awaitPromise);
  assert.equal(request.params.userGesture,true);
  assert.match(right.trace.evidenceBoundary,/actual game frames/);
});

test('prepare preflight rejects wrong origin and viewport before mouse input', async () => {
  for (const mutate of [f=>{f.context.location.origin='https://other.example';},f=>{f.context.innerWidth=801;}]) {
    const f=fixture(); mutate(f);
    await assert.rejects(f.controller.prepare());
    assert.equal(f.calls.some(call=>call.method==='Input.dispatchMouseEvent'),false);
    await assert.rejects(f.controller.turn({dx:20}),/prepare required/);
  }
});

test('lock refusal cannot be followed by a turn and release removes probe', async () => {
  const f=fixture({lockFailure:true});
  await assert.rejects(f.controller.prepare(),/lock rejected/);
  assert.equal(f.controller.getState().state,'unknown');
  const before=f.calls.length;
  await assert.rejects(f.controller.turn({dx:20}),/prepare required/);
  assert.equal(f.calls.length,before);
  await f.controller.release();
  assert.equal(f.listeners.size,0);
});

test('loss of lock, focus, origin, or viewport stops before further movement', async () => {
  for (const mutate of [f=>{f.document.pointerLockElement=null;},f=>{f.document.hasFocus=()=>false;},
    f=>{f.context.innerWidth=900;},f=>{f.context.location.origin='https://other.example';}]) {
    const f=fixture(); await f.controller.prepare(); mutate(f);
    const inputs=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
    await assert.rejects(f.controller.turn({dx:40,steps:2}));
    assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,inputs);
    assert.equal(f.controller.getState().state,'unknown');
  }
});

test('failure during movement and mismatched browser events stop sequence until prepare', async () => {
  for (const options of [{failInputAt:2},{movementScale:0},
    {afterInput:(count,_context,document)=>{if(count===2)document.pointerLockElement=null;}}]) {
    const f=fixture(options); await f.controller.prepare();
    await assert.rejects(f.controller.turn({dx:80,steps:4}));
    assert.equal(f.controller.getState().state,'unknown');
    assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,2);
    const before=f.calls.length;
    await assert.rejects(f.controller.turn({dx:20}));
    assert.equal(f.calls.length,before);
    await f.controller.release();
    assert.equal(f.listeners.size,0);
  }
});

test('viewport overflow rejects without discarding verified coordinates, and release is idempotent', async () => {
  const f=fixture(); await f.controller.prepare();
  await f.controller.turn({dx:300,steps:3});
  const before=f.calls.length;
  await assert.rejects(f.controller.turn({dx:100}),/leave viewport/);
  assert.equal(f.calls.length,before);
  assert.equal(f.controller.getState().state,'ready');
  assert.deepEqual(f.controller.getState().position,{x:700,y:300});
  await f.controller.turn({dx:-100});
  await f.controller.release();
  await f.controller.release();
  assert.equal(f.document.pointerLockElement,null);
  assert.equal(f.listeners.size,0);
  assert.equal(f.controller.getState().state,'unprepared');
  await f.controller.prepare();
  assert.equal(f.controller.getState().state,'ready');
});

test('prepare preserves another target lock, release also leaves that target unchanged', async () => {
  const f=fixture(); f.document.pointerLockElement={id:'other'};
  await assert.rejects(f.controller.prepare(),/Another element owns/);
  assert.equal(f.options.exitCount,undefined);
  assert.equal(f.calls.some(call=>call.method==='Input.dispatchMouseEvent'),false);
  const other={id:'replacement'};
  f.document.pointerLockElement=other;
  await f.controller.release();
  assert.equal(f.document.pointerLockElement,other);
  assert.equal(f.listeners.size,0);
});

test('release waits for asynchronous pointer lock exit', async () => {
  const f=fixture({asyncExit:true});
  await f.controller.prepare();
  await f.controller.release();
  assert.equal(f.document.pointerLockElement,null);
  assert.equal(f.listeners.size,0);
});

test('arm captures a normal menu click and prepare adopts its lock without input or exit', async () => {
  const f=fixture();
  await f.controller.arm();
  assert.ok(f.calls.every(call=>call.method==='Runtime.evaluate'));
  f.emit('mousemove',{clientX:720,clientY:80});
  f.emit('mousedown',{clientX:720,clientY:80,buttons:1});
  f.emit('mouseup',{clientX:720,clientY:80,buttons:0});
  f.document.pointerLockElement=f.element;
  f.emit('pointerlockchange');
  const prepared=await f.controller.prepare();
  assert.equal(prepared.adoptedExistingLock,true);
  assert.deepEqual(prepared.position,{x:720,y:80});
  assert.equal(f.options.exitCount,undefined);
  assert.equal(f.calls.some(call=>call.method==='Input.dispatchMouseEvent'),false);
  await f.controller.turn({dx:-120,steps:3});
  assert.deepEqual(f.controller.getState().position,{x:600,y:80});
  await f.controller.release();
  assert.ok([...f.eventListeners.values()].every(listeners=>listeners.size===0));
});

test('already locked without a trusted unlocked origin is preserved and never moved', async () => {
  for (const kind of ['no-probe','locked-event-only','untrusted','held-button','locked-move','old-lock-cycle','wrong-viewport']) {
    const f=fixture();
    if (kind!=='no-probe') await f.controller.arm();
    if (kind!=='locked-event-only') f.emit('mouseup',{clientX:300,clientY:200,isTrusted:kind!=='untrusted',buttons:kind==='held-button'?1:0});
    f.document.pointerLockElement=f.element;
    f.emit('pointerlockchange');
    if (kind==='locked-event-only' || kind==='locked-move') f.emit('mousemove',{clientX:300,clientY:200,movementX:10});
    if (kind==='old-lock-cycle') {
      f.document.pointerLockElement=null;f.emit('pointerlockchange');
      f.document.pointerLockElement=f.element;f.emit('pointerlockchange');
    }
    if (kind==='wrong-viewport') f.context.innerWidth=801;
    await assert.rejects(f.controller.prepare(),/origin|Viewport/);
    assert.equal(f.document.pointerLockElement,f.element,kind);
    assert.equal(f.options.exitCount,undefined,kind);
    assert.equal(f.calls.some(call=>call.method==='Input.dispatchMouseEvent'),false,kind);
    await assert.rejects(f.controller.turn({dx:20}),/prepare required/);
  }
});

test('repeated prepare reuses verified coordinates without releasing an existing lock', async () => {
  const f=fixture(); await f.controller.prepare();
  await f.controller.turn({dx:120});
  const inputCount=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
  const prepared=await f.controller.prepare();
  assert.equal(prepared.adoptedExistingLock,true);
  assert.deepEqual(prepared.position,{x:520,y:300});
  assert.equal(f.options.exitCount,undefined);
  assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,inputCount);
});

test('external movement between turns invalidates known coordinates before the next input', async () => {
  const f=fixture(); await f.controller.prepare();
  f.emit('mousemove',{movementX:20});
  const before=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
  await assert.rejects(f.controller.turn({dx:40}),/outside this controller/);
  assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,before);
  await assert.rejects(f.controller.prepare(),/no trusted unlocked mouse origin/);
});

test('session 7 zero-motion trace preserves a known origin and verifies both finite turns', async () => {
  // Reproduce the before-turn seq 3 event in 1791892607889-turn.json.
  const f=fixture({viewport:[1266,626],rect:{left:0,top:0,right:1266,bottom:626},freezeLockedClient:true});
  const prepared=await f.controller.prepare();
  assert.deepEqual(prepared.position,{x:633,y:313});
  f.emit('mousemove',{movementX:0,movementY:0,buttons:0,clientX:633,clientY:313});
  const right=await f.controller.turn({dx:180,dy:0,steps:4});
  assert.deepEqual(right.position,{x:813,y:313});
  assert.deepEqual(right.trace.steps.map(step=>step.actual),Array.from({length:4},()=>({dx:45,dy:0})));
  const before=right.trace.observations.find(item=>item.phase==='before-step-1');
  assert.equal(before.expectedProbeSeq,2);
  assert.equal(before.probeSeq,3);
  assert.equal(before.expectedLockEpoch,1);
  assert.equal(before.lockEpoch,1);
  assert.equal(before.probeEvents.at(-1).lockChanged,false);
  f.emit('mousemove',{clientX:633,clientY:313});
  const inputs=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
  const again=await f.controller.prepare();
  assert.deepEqual(again.position,{x:813,y:313});
  assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,inputs);
  f.emit('mousemove',{clientX:633,clientY:313});
  const left=await f.controller.turn({dx:-180,steps:4});
  assert.deepEqual(left.position,{x:633,y:313});
  assert.deepEqual(left.trace.steps.map(step=>step.actual.dx),[-45,-45,-45,-45]);
  assert.match(left.trace.evidenceBoundary,/actual game frames/);
});

test('zero-looking mouse reports cannot hide motion, buttons, untrusted input, or changed client coordinates', async () => {
  for (const values of [{movementX:1},{movementY:-1},{buttons:1},{isTrusted:false},
    {clientX:401},{clientY:301},{clientX:null},{movementX:null}]) {
    const f=fixture();await f.controller.prepare();
    f.emit('mousemove');
    f.emit('mousemove',values);
    const inputs=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
    await assert.rejects(f.controller.turn({dx:40}),/outside this controller/);
    assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,inputs);
    assert.equal(f.controller.getState().state,'unknown');
  }
});

test('a button press and release is rejected even when followed by a zero-motion report', async () => {
  const f=fixture();await f.controller.prepare();
  f.emit('mousedown',{buttons:1});f.emit('mouseup',{buttons:0});f.emit('mousemove');
  const inputs=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
  await assert.rejects(f.controller.turn({dx:40}),/outside this controller/);
  assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,inputs);
});

test('zero-motion reports cannot establish an unknown locked origin or mask a fresh state change', async () => {
  const unknown=fixture();await unknown.controller.arm();
  unknown.document.pointerLockElement=unknown.element;unknown.emit('pointerlockchange');unknown.emit('mousemove');
  await assert.rejects(unknown.controller.prepare(),/no trusted unlocked mouse origin/);
  assert.equal(unknown.calls.some(call=>call.method==='Input.dispatchMouseEvent'),false);
  for (const mutate of [f=>{f.document.pointerLockElement=null;f.emit('pointerlockchange');f.document.pointerLockElement=f.element;f.emit('pointerlockchange');},
    f=>{f.document.hasFocus=()=>false;},f=>{f.context.innerWidth=801;},f=>{f.context.location.origin='https://other.example';}]) {
    const f=fixture();await f.controller.prepare();f.emit('mousemove');mutate(f);
    const inputs=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
    await assert.rejects(f.controller.turn({dx:40}));
    assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,inputs);
  }
});

test('pre-input rejection retains fresh probe events and expected sequence in the failed trace', async () => {
  const f=fixture();
  await f.controller.prepare();
  const inputsBefore=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
  f.emit('mousemove',{movementX:7,movementY:0});
  await assert.rejects(f.controller.turn({dx:40}),/outside this controller/);
  const trace=f.controller.getTrace().at(-1);
  assert.equal(trace.status,'failed');
  const before=trace.observations.find(item=>item.phase==='before-step-1');
  assert.equal(before.probeSeq,before.expectedProbeSeq+1);
  assert.equal(before.lockEpoch,before.expectedLockEpoch);
  assert.equal(before.probeEvents.at(-1).type,'mousemove');
  assert.equal(before.probeEvents.at(-1).movementX,7);
  assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,inputsBefore);
});

test('an untrusted unlocked anchoring event makes preparation fail', async () => {
  const f=fixture({trusted:false});
  await assert.rejects(f.controller.prepare(),/Trusted unlocked origin/);
  await assert.rejects(f.controller.turn({dx:40}),/prepare required/);
  await f.controller.release();
});

test('redundant unlocked notification after the normal close click preserves its trusted origin', async () => {
  const f=fixture();
  await f.controller.arm();
  f.emit('mousemove',{clientX:720,clientY:34});
  f.emit('mousedown',{clientX:720,clientY:34,buttons:1});
  f.emit('mouseup',{clientX:720,clientY:34,buttons:0});
  f.emit('pointerlockchange');
  f.document.pointerLockElement=f.element;
  f.emit('pointerlockchange');
  const prepared=await f.controller.prepare();
  assert.equal(prepared.adoptedExistingLock,true);
  assert.deepEqual(prepared.position,{x:720,y:34});
  assert.equal(f.options.exitCount,undefined);
  assert.equal(f.calls.some(call=>call.method==='Input.dispatchMouseEvent'),false);
  const events=Object.values(f.context.window)[0].events;
  assert.equal(events[3].hasLock,false);
  assert.equal(events[3].previousHasLock,false);
  assert.equal(events[4].hasLock,true);
  assert.equal(events[4].previousHasLock,false);
});

test('a real locked-to-unlocked transition invalidates the earlier trusted origin', async () => {
  const f=fixture();
  await f.controller.arm();
  f.emit('mouseup',{clientX:720,clientY:34});
  f.document.pointerLockElement=f.element;
  f.emit('pointerlockchange');
  f.document.pointerLockElement=null;
  f.emit('pointerlockchange');
  f.document.pointerLockElement=f.element;
  f.emit('pointerlockchange');
  await assert.rejects(f.controller.prepare(),/no trusted unlocked mouse origin/);
  assert.equal(f.calls.some(call=>call.method==='Input.dispatchMouseEvent'),false);
});

test('duplicate locked notifications between turns preserve the verified position', async () => {
  const f=fixture(); await f.controller.prepare();
  f.emit('pointerlockchange');
  const result=await f.controller.turn({dx:60,steps:2});
  assert.deepEqual(result.position,{x:460,y:300});
});

test('duplicate locked notifications during a turn are retained but are not mouse movement', async () => {
  const f=fixture({afterInput:(count,_context,_document,emit)=>{if(count>1)emit('pointerlockchange');}});
  await f.controller.prepare();
  const result=await f.controller.turn({dx:60,steps:2});
  assert.deepEqual(result.trace.steps.map(step=>step.actual.dx),[30,30]);
  assert.ok(result.trace.steps.every(step=>step.events.some(event=>event.type==='pointerlockchange')));
});

test('duplicate locked notification before repeated prepare reuses a turned position', async () => {
  const f=fixture(); await f.controller.prepare(); await f.controller.turn({dx:80});
  f.emit('pointerlockchange');
  const before=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
  const result=await f.controller.prepare();
  assert.deepEqual(result.position,{x:480,y:300});
  assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,before);
});

test('real release-and-relock between turns still invalidates the known position', async () => {
  const f=fixture(); await f.controller.prepare();
  f.document.pointerLockElement=null;f.emit('pointerlockchange');
  f.document.pointerLockElement=f.element;f.emit('pointerlockchange');
  const before=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
  await assert.rejects(f.controller.turn({dx:40}),/outside this controller|lock changed/);
  assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,before);
});

test('untrusted duplicate lock notification cannot bypass input checks', async () => {
  const f=fixture(); await f.controller.prepare();
  f.emit('pointerlockchange',{isTrusted:false});
  await assert.rejects(f.controller.turn({dx:40}),/outside this controller/);
  assert.equal(f.controller.getState().state,'unknown');
});

test('explicit prepare without activation works only on an already focused page', async () => {
  const f=fixture(); await f.controller.prepare({activate:false});
  assert.equal(f.calls.some(call=>call.method==='Page.bringToFront'),false);
  const background=fixture({focus:false});
  await assert.rejects(background.controller.prepare({activate:false}),/not focused/);
  assert.equal(background.calls.some(call=>call.method==='Page.bringToFront'||call.method==='Input.dispatchMouseEvent'),false);
});

test('default prepare retains the Chrome activation step even when DOM focus reports true', async () => {
  const f=fixture();await f.controller.prepare();
  assert.equal(f.calls.filter(call=>call.method==='Page.bringToFront').length,1);
});

test('invalid preparation activation option does not issue transport calls', async () => {
  const f=fixture();
  await assert.rejects(f.controller.prepare({activate:'no'}),/boolean/);
  assert.equal(f.calls.length,0);
});

test('prepare activates a background page and records a lock reclaimed during activation', async () => {
  const f=fixture({focus:false,onBringToFront:(_context,document,element,emit)=>{document.pointerLockElement=element;emit('pointerlockchange');}});
  await assert.rejects(f.controller.prepare(),/no trusted unlocked mouse origin/);
  assert.equal(f.calls.some(call=>call.method==='Input.dispatchMouseEvent'),false);
  assert.ok(f.controller.getTrace()[0].observations.some(item=>item.phase==='after-activation'&&item.hasLock));
});

test('a lock reclaimed after probe installation is refused before origin movement', async () => {
  let triggered=false;
  const f=fixture({afterEvaluate:(expression,_context,document,element,emit)=>{
    if(!triggered&&expression.includes('probe.listener = event')) {triggered=true;document.pointerLockElement=element;emit('pointerlockchange');}
  }});
  await assert.rejects(f.controller.prepare(),/reclaimed before origin/);
  assert.equal(f.calls.some(call=>call.method==='Input.dispatchMouseEvent'),false);
});

test('planTurn reports CSS pixel bounds with no transport calls and no fixed angle', async () => {
  const f=fixture(); await f.controller.prepare();
  const before=f.calls.length;
  const plan=f.controller.planTurn({dx:300,dy:0,steps:3});
  assert.equal(plan.withinViewport,true);
  assert.equal(plan.coordinateSpace,'viewport-css-pixels');
  assert.deepEqual(plan.to,{x:700,y:300});
  assert.deepEqual(plan.availableDisplacement,{minDx:-400,maxDx:399,minDy:-300,maxDy:299});
  assert.equal(plan.cameraAngleKnown,false);
  assert.equal(f.calls.length,before);
  assert.deepEqual(f.controller.getState().viewport,[800,600]);
});

test('release waits through a redundant locked notification for the actual asynchronous exit', async () => {
  const f=fixture({asyncExit:true,redundantExit:true});
  await f.controller.prepare();
  await f.controller.release();
  assert.equal(f.document.pointerLockElement,null);
});

test('a rejected boundary plan does not bypass fresh external-input checks', async () => {
  const f=fixture();await f.controller.prepare();await f.controller.turn({dx:300});
  await assert.rejects(f.controller.turn({dx:100}),error=>error.code==='VIEWPORT_BOUNDARY');
  f.emit('mousemove',{movementX:1});
  const before=f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length;
  await assert.rejects(f.controller.turn({dx:-80}),/outside this controller/);
  assert.equal(f.calls.filter(call=>call.method==='Input.dispatchMouseEvent').length,before);
});

test('an incomplete duplicate-notification history remains unsafe', async () => {
  const f=fixture();await f.controller.prepare();
  for(let index=0;index<70;index++)f.emit('pointerlockchange');
  await assert.rejects(f.controller.turn({dx:20}),/history missing/);
  assert.equal(f.controller.getState().state,'unknown');
});

test('origin center uses the fresh target rectangle immediately before input', async () => {
  const options={afterEvaluate:expression=>{
    if(expression.includes('probe.listener = event'))options.rect={left:400,top:200,right:700,bottom:400};
  }};
  const f=fixture(options);
  const prepared=await f.controller.prepare();
  assert.deepEqual(prepared.position,{x:550,y:300});
});

test('pixel budget accounts for fractional observed origins and integer turn deltas', async () => {
  const f=fixture();await f.controller.arm();
  f.emit('mouseup',{clientX:400.3,clientY:300.8});
  f.document.pointerLockElement=f.element;f.emit('pointerlockchange');
  await f.controller.prepare();
  assert.deepEqual(f.controller.getState().availableDisplacement,{minDx:-400,maxDx:399,minDy:-300,maxDy:299});
});
