const {randomUUID}=require('node:crypto');
// Browser/session ownership outlives one daily execution. Only transient entry
// and recovery budgets belong to an attempt; task receipts and SMS latches do not.
async function begin(adapter,input={},start=()=>require('./daily-clock.cjs').begin(adapter)){
 const id=input.attemptId??randomUUID();
 if(typeof id!=='string'||!id.length||id.length>128)throw Error('INVALID_DAILY_ATTEMPT_ID');
 if(adapter.dailyAttemptId===id)return {accepted:true,attemptId:id,reused:true};
 await start();
 delete adapter.entryGuard;delete adapter.nextTaskObservation;delete adapter.monthlyState;
 adapter.dailyAttemptId=id;
 return {accepted:true,attemptId:id,reused:false};
}
function status(adapter){
 const g=adapter.entryGuard;
 return {attemptId:adapter.dailyAttemptId??null,entry:g?{status:g.status,error:g.error,
  startedAt:g.runtime?.startedAt??null,lastProgressAt:g.runtime?.lastProgressAt??null}:null};
}
module.exports={begin,status};
