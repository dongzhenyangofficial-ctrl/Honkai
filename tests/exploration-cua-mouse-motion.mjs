import test from 'node:test';
import assert from 'node:assert/strict';
import {movePointer} from '../scripts/exploration-cua-mouse-motion.mjs';

test('pointer motion validates the complete request before sending any input', async () => {
  const calls=[];const cdp={send:async (...args)=>{calls.push(args);}};
  for(const options of [undefined,{from:[0,0],to:[801,0],viewport:[800,600]},
    {from:[0,0],to:[401,0],viewport:[800,600]},
    {from:[0,0],to:[20,0],viewport:[800,600],steps:0}]) {
    await assert.rejects(movePointer(cdp,options));
  }
  assert.equal(calls.length,0);
});

test('pointer motion keeps immutable validated coordinates across awaits', async () => {
  const from=[100,100],to=[300,100],viewport=[800,600],calls=[];
  const cdp={send:async (method,params)=>{
    calls.push({method,params});
    if(calls.length===1) {from[0]=700;to[0]=4000;viewport[0]=5000;}
  }};
  const result=await movePointer(cdp,{from,to,viewport,steps:4});
  assert.deepEqual(calls.map(call=>call.params.x),[150,200,250,300]);
  assert.deepEqual(result.from,[100,100]);assert.deepEqual(result.to,[300,100]);
  assert.equal(result.coordinateSpace,'viewport-css-pixels');
  assert.equal(result.cameraAngleKnown,false);
  assert.ok(calls.every(call=>call.method==='Input.dispatchMouseEvent'&&call.params.type==='mouseMoved'&&call.params.button==='none'&&call.params.buttons===0));
});

test('transport failure throws its bounded trace and never continues or retries', async () => {
  let calls=0;
  const cdp={send:async ()=>{if(++calls===2)throw new Error('transport unavailable');}};
  await assert.rejects(movePointer(cdp,{from:[100,100],to:[300,100],viewport:[800,600],steps:4}),error=>{
    assert.match(error.message,/transport unavailable/);
    assert.equal(error.trace.status,'failed_no_retry');
    assert.equal(error.trace.calls.length,2);
    assert.ok(error.trace.finishedAt);
    return true;
  });
  assert.equal(calls,2);
});
