'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {selectSecondaryMonitor,selectNewWindow,verifyLayout}=require('./secondary-window-policy.cjs');
const execute=promisify(execFile);
const project=path.resolve(__dirname,'..');
function localCalibration(){
  try{return require('../config/secondary-display.json');}
  catch(error){
    if(error.code==='MODULE_NOT_FOUND')throw Error('DISPLAY_LAYOUT_NEEDS_CALIBRATION');
    throw error;
  }
}
const waitFor=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function safeFailureCode(error,fallback='BROWSER_HOST_START_FAILED'){
  if(typeof error?.code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code))return error.code;
  const match=typeof error?.message==='string'&&error.message.match(/^([A-Z][A-Z0-9_]{0,79})(?::\d+)?$/);
  return match?match[1]:fallback;
}
function startupFailureRecord(error,{pid,secondaryLaunchId=null,startedAt,evidencePath=null,failedAt=new Date().toISOString()}){
  return {version:1,kind:'browser-host-startup-failure',pid,secondaryLaunchId,startedAt,failedAt,
    errorCode:safeFailureCode(error),evidencePath};
}
function matchesStartupFailure(record,{pid,secondaryLaunchId=null,startedAt}){
  return Number.isInteger(pid)&&pid>0&&record?.version===1&&record.kind==='browser-host-startup-failure'&&record.pid===pid&&
    record.secondaryLaunchId===secondaryLaunchId&&Number.isFinite(Date.parse(record.failedAt))&&
    Date.parse(record.startedAt)>=startedAt&&Date.parse(record.failedAt)>=startedAt&&
    typeof record.errorCode==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(record.errorCode);
}
async function native(action='snapshot',args={}){
  const argv=['-NoProfile','-NonInteractive','-File',path.join(project,'scripts','secondary-window-native.ps1'),'-Action',action];
  for(const [key,value] of Object.entries(args))argv.push('-'+key,String(value));
  const {stdout}=await execute('powershell.exe',argv,{windowsHide:true,timeout:15000,maxBuffer:1024*1024,encoding:'utf8'});
  return JSON.parse(stdout.replace(/^\uFEFF/,'').trim());
}
function displayKey(monitors){return JSON.stringify([...monitors].sort((a,b)=>a.device.localeCompare(b.device)));}
function initialBounds(monitor,calibration=localCalibration()){
  // Conservative DIP rectangle for this machine's calibrated display.
  // Both observed logical coordinate systems and physical pixels contain it, with
  // room for borders. A changed display layout must be recalibrated, never guessed.
  if(monitor.device!==calibration.monitorDevice || monitor.scalePercent!==calibration.scalePercent ||
    !['x','y','width','height'].every(key=>monitor.work[key]===calibration.work[key]))throw Error('DISPLAY_LAYOUT_NEEDS_CALIBRATION');
  return {...calibration.initialBounds};
}
function finalBounds(monitor,calibration=localCalibration()){initialBounds(monitor,calibration);return {...calibration.finalBounds};}
function pendingAuxiliaryWindow(candidates,newWindows,snapshot,plan){
  // This narrow shape was observed during Chrome startup. It is only grounds
  // to wait, never permission to ignore an extra window or resize/navigate.
  if(candidates.length!==2||newWindows.length!==candidates.length)return null;
  const blank=candidates.filter(window=>/^about:blank(?: - Google Chrome)?$/.test(window.title)&&
    !window.maximized&&window.rect.width>=640&&window.rect.height>=480);
  if(blank.length!==1)return null;
  const main=blank[0],auxiliary=candidates.find(window=>window.id!==main.id);
  if(auxiliary.title!==''||auxiliary.maximized||auxiliary.rect.width>320||auxiliary.rect.height>160||
    auxiliary.processId!==main.processId||auxiliary.processPath!==main.processPath)return null;
  if(!snapshot.profileProcessIds.includes(main.processId))throw Error('NEW_WINDOW_PROFILE_MISMATCH');
  const monitor=selectSecondaryMonitor(snapshot.monitors,plan.monitorDevice);
  for(const window of candidates){
    const r=window.rect,w=monitor.work;
    if(r.x<w.x||r.y<w.y||r.x+r.width>w.x+w.width||r.y+r.height>w.y+w.height)throw Error('NEW_WINDOW_OUTSIDE_SECONDARY');
  }
  return main;
}
function assertPendingIdentity(expected,current){
  if(expected&&(String(expected.id)!==String(current?.id)||expected.processId!==current?.processId||
    expected.processPath!==current?.processPath||expected.className!==current?.className||
    !/^about:blank(?: - Google Chrome)?$/.test(current?.title)))throw Error('SECONDARY_INITIAL_WINDOW_IDENTITY_CHANGED');
}
async function prepare(planPath,id,profile){
  const plan=JSON.parse(await fs.readFile(planPath,'utf8'));
  if(plan.id!==id || path.resolve(plan.profile)!==path.resolve(profile))throw Error('SECONDARY_PLAN_IDENTITY_MISMATCH');
  if(Date.now()-Date.parse(plan.startedAt)>60000)throw Error('SECONDARY_PLAN_EXPIRED');
  const now=await native('snapshot',{TargetProfilePath:profile});
  if(now.profileProcessIds.length)throw Error('SECONDARY_PROFILE_ALREADY_RUNNING');
  if(displayKey(now.monitors)!==displayKey(plan.before.monitors))throw Error('DISPLAY_LAYOUT_CHANGED');
  const monitor=selectSecondaryMonitor(now.monitors,plan.monitorDevice);
  if(JSON.stringify(initialBounds(monitor))!==JSON.stringify(plan.initialBounds))throw Error('SECONDARY_BOUNDS_MISMATCH');
  if(JSON.stringify(finalBounds(monitor))!==JSON.stringify(plan.targetRect))throw Error('SECONDARY_FINAL_BOUNDS_MISMATCH');
  // Compare existing windows without selecting or changing any of them.
  const oldIds=new Set(plan.before.windows.map(w=>String(w.id)));
  if(now.windows.length!==plan.before.windows.length || now.windows.some(w=>!oldIds.has(String(w.id))))throw Error('WINDOW_SET_CHANGED_BEFORE_LAUNCH');
  for(const old of plan.before.windows){
    const current=now.windows.find(w=>String(w.id)===String(old.id));
    if(current.processId!==old.processId || JSON.stringify(current.rect)!==JSON.stringify(old.rect) ||
      current.minimized!==old.minimized || current.maximized!==old.maximized)throw Error('ORIGINAL_WINDOW_CHANGED');
  }
  return plan;
}
async function verifyInitialAndResize(plan,{query=native,write=fs.writeFile,now=Date.now,wait=waitFor,readyMs=10000,pollMs=250}={}){
  if(!Number.isInteger(readyMs)||readyMs<1||readyMs>30000||!Number.isInteger(pollMs)||pollMs<1||pollMs>1000)throw Error('INVALID_WINDOW_READINESS_CONFIG');
  const started=now(),deadline=started+readyMs;
  const evidence={...plan,status:'awaiting-initial-window',verificationStartedAt:new Date(started).toISOString(),enumerations:[]};
  const save=()=>write(plan.evidencePath,JSON.stringify(evidence,null,2));
  const beforeIds=new Set(plan.before.windows.map(window=>String(window.id)));
  try{
    let created,ready,pending;
    for(;;){
      const snapshot=await query('snapshot',{TargetProfilePath:plan.profile});
      const enumeration={attempt:evidence.enumerations.length+1,capturedAt:new Date(now()).toISOString(),elapsedMs:now()-started,snapshot};
      evidence.enumerations.push(enumeration);evidence.first??=snapshot;
      // Persist even a rejected first enumeration; an ambiguous result alone
      // cannot establish whether Chrome had zero or multiple visible windows.
      await save();
      if(displayKey(snapshot.monitors)!==displayKey(plan.before.monitors))throw Error('DISPLAY_LAYOUT_CHANGED');
      for(const original of plan.before.windows){
        const current=snapshot.windows.find(window=>String(window.id)===String(original.id));
        if(current&&current.visible!==original.visible)throw Error('ORIGINAL_WINDOW_CHANGED');
      }
      try{created=selectNewWindow(plan.before.windows,snapshot.windows);}
      catch(error){
        if(error.code!=='NEW_WINDOW_AMBIGUOUS')throw error;
        const newWindows=snapshot.windows.filter(window=>!beforeIds.has(String(window.id)));
        const candidates=newWindows.filter(window=>
          window.className==='Chrome_WidgetWin_1'&&window.visible&&!window.minimized&&/(?:^|[\\/])chrome\.exe$/i.test(window.processPath));
        enumeration.candidateCount=candidates.length;
        if(candidates.length!==0){
          const main=pendingAuxiliaryWindow(candidates,newWindows,snapshot,plan);
          if(!main)throw error;
          assertPendingIdentity(pending,main);pending??=main;
          Object.assign(enumeration,{waitingFor:'auxiliary-window-disappearance',mainWindowId:main.id,
            auxiliaryWindowIds:candidates.filter(window=>window.id!==main.id).map(window=>window.id)});
          await save();
          if(now()>=deadline)throw Error('SECONDARY_AUXILIARY_WINDOW_TIMEOUT');
          await wait(Math.min(pollMs,deadline-now()));continue;
        }
        assertPendingIdentity(pending,null);
        // Wait only for a window that has not appeared. A new Chrome window in
        // an ineligible state (for example minimized) remains a rejection.
        if(snapshot.windows.some(window=>!beforeIds.has(String(window.id))&&window.className==='Chrome_WidgetWin_1'&&
          /(?:^|[\\/])chrome\.exe$/i.test(window.processPath)))throw error;
        await save();
        if(now()>=deadline){const timeout=Error('SECONDARY_INITIAL_WINDOW_TIMEOUT');timeout.code='SECONDARY_INITIAL_WINDOW_TIMEOUT';throw timeout;}
        await wait(Math.min(pollMs,deadline-now()));continue;
      }
      enumeration.candidateCount=1;
      if(snapshot.windows.filter(window=>!beforeIds.has(String(window.id))).length!==1)throw Error('NEW_WINDOW_AMBIGUOUS');
      assertPendingIdentity(pending,created);
      if(!snapshot.profileProcessIds.includes(created.processId))throw Error('NEW_WINDOW_PROFILE_MISMATCH');
      const initialLayout=verifyLayout(plan.before.windows,snapshot.windows,created.id,created.rect,snapshot.monitors);
      if(initialLayout.monitorDevice!==plan.monitorDevice)throw Error('WRONG_SECONDARY_DISPLAY');
      ready=snapshot;Object.assign(evidence,{ready,initialLayout,status:'initial-window-ready'});await save();break;
    }
    // Only a window ALREADY wholly on the secondary display can be enlarged there.
    const rect=plan.targetRect;
    const after=await query('place',{WindowId:created.id,ExpectedProcessId:created.processId,
      TargetProfilePath:plan.profile,X:rect.x,Y:rect.y,Width:rect.width,Height:rect.height,
      ExpectedX:created.rect.x,ExpectedY:created.rect.y,ExpectedWidth:created.rect.width,ExpectedHeight:created.rect.height});
    evidence.after=after;await save();
    if(displayKey(after.monitors)!==displayKey(plan.before.monitors))throw Error('DISPLAY_LAYOUT_CHANGED');
    if(after.windows.filter(window=>!beforeIds.has(String(window.id))).length!==1)throw Error('NEW_WINDOW_AMBIGUOUS');
    for(const original of plan.before.windows){
      const current=after.windows.find(window=>String(window.id)===String(original.id));
      if(current&&current.visible!==original.visible)throw Error('ORIGINAL_WINDOW_CHANGED');
    }
    const layout=verifyLayout(plan.before.windows,after.windows,created.id,rect,after.monitors);
    Object.assign(evidence,{status:'initial-window-verified',layout});await save();return evidence;
  }catch(error){
    Object.assign(evidence,{status:'initial-window-failed',errorCode:safeFailureCode(error,'SECONDARY_INITIAL_WINDOW_FAILED'),failedAt:new Date(now()).toISOString()});
    await save();error.evidencePath=plan.evidencePath;throw error;
  }
}
module.exports={native,displayKey,initialBounds,finalBounds,prepare,verifyInitialAndResize,safeFailureCode,startupFailureRecord,matchesStartupFailure};
