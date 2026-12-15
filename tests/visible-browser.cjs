'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const options=require('../src/browser-options.cjs');
const {startupFailureRecord,matchesStartupFailure}=require('../src/browser-startup.cjs');

test('all desktop launches use a visible native window even with stale display settings',()=>{
  for(const env of [{},{HONKAI_BACKGROUND:'1',HEADLESS:'1',HONKAI_SECONDARY_PLAN:'old',HONKAI_SECONDARY_BOUNDS:'invalid'}]){
    assert.deepEqual(options(env),{channel:'chrome',headless:false,chromiumSandbox:true,viewport:null});
  }
  assert.equal(options({BROWSER_CHANNEL:'msedge'}).channel,'msedge');
});

test('startup failure records expose a safe code and match only this fresh child launch',()=>{
  const fresh={pid:52,launchId:'this',startedAt:'2026-10-14T01:00:00.000Z',failedAt:'2026-10-14T01:00:01.000Z',evidencePath:'plan.json'};
  const error=Object.assign(Error('raw token=must-not-be-propagated'),{code:'NEW_WINDOW_AMBIGUOUS'});
  const record=startupFailureRecord(error,fresh),expected={pid:52,launchId:'this',startedAt:Date.parse(fresh.startedAt)};
  assert.equal(record.errorCode,'NEW_WINDOW_AMBIGUOUS');assert.equal(JSON.stringify(record).includes('token='),false);
  assert.equal(matchesStartupFailure(record,expected),true);
  for(const change of [{pid:53},{launchId:'other'},{startedAt:'2026-10-14T00:59:00.000Z'},
    {failedAt:'2026-10-14T00:59:59.000Z'},{errorCode:'raw secret'},{kind:'other'}])assert.equal(matchesStartupFailure({...record,...change},expected),false);
});
