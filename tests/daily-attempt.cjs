'use strict';
const assert=require('node:assert/strict');
const attempt=require('../src/daily-attempt.cjs'),guard=require('../src/runtime-guard.cjs'),recovery=require('../src/daily-recovery.cjs');
(async()=>{
 const clockId=require.resolve('../src/daily-clock.cjs'),original=require.cache[clockId];let resets=0;
 require.cache[clockId]={id:clockId,filename:clockId,loaded:true,exports:{begin:async()=>{resets++;}}};
 try{
  const {handle}=require('../src/relic-task.cjs');
  const receipts={commission:{status:'completed',evidence:'claim.png'},relic:{runId:'same-task',pending:{action:'开始挑战'}}};
  const ledger=new Map([['sms-command','applied']]);
  const adapter={epoch:'same-browser',entryGuard:{status:'timed_out',error:'TOTAL_TIMEOUT',runtime:{startedAt:Date.now()-3600000}},nextTaskObservation:{id:'old-frame'},smsRequested:true,smsSent:true,ledger,receipts};
  await handle(adapter,{action:'daily_begin',attemptId:'attempt-1'});
  assert.equal(resets,1);assert.equal(adapter.entryGuard,undefined);assert.equal(adapter.nextTaskObservation,undefined);
  assert.equal(adapter.ledger,ledger);assert.equal(adapter.receipts,receipts);assert.equal(adapter.smsRequested,true);assert.equal(adapter.smsSent,true);
  adapter.entryGuard={status:'running'};const frame={targets:[],screenshot:'fresh.png'};
  const monthlyState={stage:'active',revealed:true,claimAttempts:2};adapter.monthlyState=monthlyState;
  assert.equal(guard.check(adapter.entryGuard,frame,'guest'),true);
  const started=adapter.entryGuard.runtime.startedAt;
  assert.equal(guard.check(adapter.entryGuard,frame,'guest',started+guard.limits.total),false);
  assert.equal(adapter.entryGuard.error,'TOTAL_TIMEOUT');
  assert.equal((await handle(adapter,{action:'daily_begin',attemptId:'attempt-1'})).reused,true);
  assert.equal(resets,1);assert.equal(adapter.entryGuard.error,'TOTAL_TIMEOUT','duplicate begin cannot renew an expired budget');
  assert.equal(adapter.monthlyState,monthlyState);
  let stored={runId:'old-recovery',epoch:adapter.epoch,attemptId:'attempt-1',stage:'login',status:'needs_attention',error:'RECOVERY_BUDGET_EXHAUSTED',recoveryAttempts:3,agentCalls:3,history:[]};
  const storage={load:async()=>structuredClone(stored),save:async c=>{stored=structuredClone(c);}};let executed=0;
  const args={adapter,stage:'login',storage,execute:async()=>{executed++;return {ready:true};},io:{observe:async()=>{throw Error('unexpected observation');}}};
  await assert.rejects(recovery.run(args),/RECOVERY_BUDGET_EXHAUSTED/);assert.equal(executed,0);
  await handle(adapter,{action:'daily_begin',attemptId:'attempt-2'});
  assert.equal(resets,2);assert.equal(adapter.entryGuard,undefined);assert.equal(adapter.monthlyState,undefined);
  assert.equal((await recovery.run(args)).ready,true);assert.equal(executed,1);
  assert.equal(stored.attemptId,'attempt-2');assert.equal(stored.agentCalls,0);assert.equal(stored.recoveryAttempts,0);
  assert.notEqual(stored.runId,'old-recovery');assert.equal(adapter.receipts,receipts);
  const gate={status:'timed_out'},beforeId=adapter.dailyAttemptId;adapter.entryGuard=gate;
  await assert.rejects(attempt.begin(adapter,{attemptId:'attempt-3'},async()=>{throw Error('disk denied');}),/disk denied/);
  assert.equal(adapter.dailyAttemptId,beforeId);assert.equal(adapter.entryGuard,gate);
  await assert.rejects(attempt.begin(adapter,{attemptId:''}),/INVALID_DAILY_ATTEMPT_ID/);
  console.log('PASS daily attempt: real begin route resets old entry/recovery budgets, same-attempt timeout remains terminal, receipts/SMS preserved and failed begin atomic');
 }finally{if(original)require.cache[clockId]=original;else delete require.cache[clockId];}
})().catch(e=>{console.error(e);process.exitCode=1;});
