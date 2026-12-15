'use strict';
function safeFailureCode(error,fallback='BROWSER_HOST_START_FAILED'){
  if(typeof error?.code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code))return error.code;
  const match=typeof error?.message==='string'&&error.message.match(/^([A-Z][A-Z0-9_]{0,79})(?::\d+)?$/);
  return match?match[1]:fallback;
}
function startupFailureRecord(error,{pid,launchId=null,startedAt,evidencePath=null,failedAt=new Date().toISOString()}){
  return {version:1,kind:'browser-host-startup-failure',pid,launchId,startedAt,failedAt,
    errorCode:safeFailureCode(error),evidencePath};
}
function matchesStartupFailure(record,{pid,launchId=null,startedAt}){
  return Number.isInteger(pid)&&pid>0&&record?.version===1&&record.kind==='browser-host-startup-failure'&&record.pid===pid&&
    record.launchId===launchId&&Number.isFinite(Date.parse(record.failedAt))&&
    Date.parse(record.startedAt)>=startedAt&&Date.parse(record.failedAt)>=startedAt&&
    typeof record.errorCode==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(record.errorCode);
}
module.exports={safeFailureCode,startupFailureRecord,matchesStartupFailure};
