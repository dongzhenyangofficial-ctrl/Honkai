'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {pathToFileURL} = require('node:url');

const ORIGIN = 'https://sr.mihoyo.com';
const SELECTOR = '.game-player__event-layer';
const STATE = Symbol.for('honkai.secondary-game-control.v1');
const OPS = new Set(['diagnostics','capture','arm','anchor','prepare','planTurn','turn','turnScoped','release','key']);
const KEYS = new Set(['w','a','s','d','m','Escape','1','2','3','4']);
const CAMERA_OPS = new Set(['arm','prepare','planTurn','turn','turnScoped']);
const INPUT_OPS = new Set(['arm','anchor','prepare','turn','turnScoped','key']);
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));

function validate(input) {
  if (!input || input.action !== 'secondary_control' || !OPS.has(input.operation)) throw Error('SECONDARY_OPERATION_NOT_ALLOWED');
  const allowed = new Set(['action','operation','secondaryLaunchId','epoch','expectedViewport']);
  if (input.operation === 'prepare') allowed.add('activate');
  if (['turn','planTurn','turnScoped'].includes(input.operation)) for (const key of ['dx','dy','steps']) allowed.add(key);
  if (input.operation === 'key') for (const key of ['key','holdMs']) allowed.add(key);
  if (input.operation === 'anchor') for (const key of ['x','y']) allowed.add(key);
  if (Object.keys(input).some(key => !allowed.has(key))) throw Error('SECONDARY_UNEXPECTED_PARAMETER');
  if (typeof input.secondaryLaunchId !== 'string' || !input.secondaryLaunchId || typeof input.epoch !== 'string' || !input.epoch) throw Error('SECONDARY_IDENTITY_REQUIRED');
  if (input.expectedViewport !== undefined && (!Array.isArray(input.expectedViewport) || input.expectedViewport.length !== 2 || !input.expectedViewport.every(n => Number.isInteger(n) && n > 0 && n <= 16384))) throw Error('SECONDARY_INVALID_VIEWPORT');
  if ((INPUT_OPS.has(input.operation) || input.operation === 'planTurn') && !input.expectedViewport) throw Error('SECONDARY_VIEWPORT_REQUIRED');
  if (input.activate !== undefined && typeof input.activate !== 'boolean') throw Error('SECONDARY_INVALID_ACTIVATE');
  if (input.operation === 'anchor' && ![input.x,input.y].every(Number.isInteger)) throw Error('SECONDARY_INVALID_ANCHOR');
  if (input.operation === 'key' && (!KEYS.has(input.key) || (input.holdMs !== undefined && (!Number.isInteger(input.holdMs) || input.holdMs < 50 || input.holdMs > (['w','a','s','d'].includes(input.key) ? 3000 : 1000))))) throw Error('SECONDARY_INVALID_KEY');
  if (['turn','planTurn','turnScoped'].includes(input.operation)) {
    const {dx,dy=0,steps=4} = input;
    if (![dx,dy].every(Number.isInteger) || Math.hypot(dx,dy) === 0 || Math.hypot(dx,dy) > 300 || !Number.isInteger(steps) || steps < 1 || steps > 16) throw Error('SECONDARY_INVALID_TURN');
  }
}

async function readPage(page) {
  return page.evaluate(selector => {
    const element = document.querySelector(selector), rect = element?.getBoundingClientRect();
    const style = element ? getComputedStyle(element) : null;
    const visible = target => {
      const box = target.getBoundingClientRect(), computed = getComputedStyle(target);
      return target.getClientRects().length > 0 && computed.display !== 'none' &&
        computed.visibility !== 'hidden' && computed.visibility !== 'collapse' && Number(computed.opacity) !== 0 &&
        box.right > Math.max(0,box.left) && box.bottom > Math.max(0,box.top) && box.left < innerWidth && box.top < innerHeight;
    };
    // Inspect only browser-owned dialog DOM. The streamed game frame, account
    // balances and cloud-time labels are not part of this diagnostic.
    const interrupted = [...document.querySelectorAll('.van-dialog,[role="dialog"],dialog')].find(dialog => {
      if (!visible(dialog)) return false;
      const text = dialog.innerText || '';
      return /连接中断|已中断连接|连接断开/.test(text) &&
        [...dialog.querySelectorAll('button,[role="button"]')].some(button =>
          visible(button) && button.textContent?.trim() === '退出游戏');
    });
    return {origin:location.origin,viewport:[innerWidth,innerHeight],focus:document.hasFocus(),visibility:document.visibilityState,
      devicePixelRatio,hasLock:!!document.pointerLockElement,lockedMatches:!!element && document.pointerLockElement === element,
      cloudInterrupted:!!interrupted,
      cloudInterruption:interrupted ? {source:'visible-cloud-dialog',exitAvailable:true,
        errorCode:/-1022\b/.test(interrupted.innerText || '') ? -1022 : null} : null,
      targetRect:rect ? {left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom} : null,
      targetVisible:!!element && element.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && Number(style.opacity) !== 0 && Math.max(0,rect.left)<Math.min(innerWidth,rect.right) && Math.max(0,rect.top)<Math.min(innerHeight,rect.bottom),
      activeTag:document.activeElement?.tagName || null,activeClass:typeof document.activeElement?.className === 'string' ? document.activeElement.className : null};
  },SELECTOR);
}

function guard(observation, viewport, {focus=false,target=false}={}) {
  if (observation.origin !== ORIGIN) throw Error('SECONDARY_ORIGIN_CHANGED');
  if (viewport && (observation.viewport[0] !== viewport[0] || observation.viewport[1] !== viewport[1])) throw Error('SECONDARY_VIEWPORT_CHANGED');
  if (focus && (!observation.focus || observation.visibility !== 'visible')) throw Error('SECONDARY_PAGE_NOT_FOCUSED');
  if (target && observation.cloudInterrupted) throw Error('SECONDARY_CLOUD_INTERRUPTED');
  if (target && !observation.targetVisible) throw Error('SECONDARY_GAME_TARGET_NOT_VISIBLE');
}

async function saveCapture(page, observation) {
  const bytes = await page.screenshot({type:'png',scale:'css'});
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a') throw Error('SECONDARY_INVALID_SCREENSHOT');
  const pixels = [bytes.readUInt32BE(16),bytes.readUInt32BE(20)];
  if (pixels[0] !== observation.viewport[0] || pixels[1] !== observation.viewport[1]) throw Error('SECONDARY_SCREENSHOT_SIZE_CHANGED');
  const directory = path.join(require('./data-root.cjs'),'artifacts','secondary-control');
  await fs.mkdir(directory,{recursive:true});
  const screenshot = path.join(directory,`${Date.now()}-${randomUUID()}.png`);
  await fs.writeFile(screenshot,bytes);
  return {screenshot,pixels,scale:'css',coordinateSpace:'viewport-css-pixels'};
}

async function loadCameraModule() {
  const file=path.resolve(__dirname,'../scripts/exploration-cua-camera.mjs');
  // Reload revised diagnostics only when constructing a new controller. Existing
  // controller state remains attached to the adapter until explicitly disposed.
  return import(pathToFileURL(file).href+'?mtime='+(await fs.stat(file)).mtimeMs);
}
function createHandler({getLaunchId=()=>process.env.HONKAI_SECONDARY_LAUNCH_ID,
  loadCamera=loadCameraModule,
  capture=saveCapture,wait=sleep}={}) {
  function identity(adapter,input) {
    if (!getLaunchId() || input.secondaryLaunchId !== getLaunchId() || input.epoch !== adapter.epoch) throw Error('SECONDARY_CONTROL_OWNER_MISMATCH');
    if (!adapter.page || adapter.page.isClosed()) throw Error('SECONDARY_PAGE_CLOSED');
  }
  async function dispose(state) {
    const cleanup = {};
    if (state.heldKey) {
      try { await state.page.keyboard.up(state.heldKey); cleanup.keyReleased=state.heldKey; state.heldKey=null; }
      catch (error) { cleanup.keyReleaseError=error.message; }
    }
    if (state.camera) {
      try { cleanup.release = await state.camera.release(); }
      catch (error) { cleanup.releaseError = error.message; }
    }
    if (state.cdp) {
      try { await state.cdp.detach(); cleanup.detached = true; }
      catch (error) { cleanup.detachError = error.message; }
    }
    state.camera = null; state.cdp = null; state.viewport = null;
    return cleanup;
  }
  async function observeReleased(adapter,state,input,result) {
    // Session 2026-10-15 re-locked milliseconds after exitPointerLock resolved;
    // its later 650 ms frame showed an SDK/menu transition. These are bounded
    // local observation defaults, not a promise about every stream's latency.
    const budgetMs=1500,minimumWindowMs=650,stableForMs=300,intervalMs=100;
    const startedAt=Date.now();let requestedWaitMs=0,unlockedSince=null;
    const observation=result.releaseObservation={status:'observing',budgetMs,minimumWindowMs,stableForMs,intervalMs,
      basis:'fresh browser lock observations only; game scene and cloud frame freshness require caller review',samples:[]};
    while(true){
      const elapsedMs=Math.max(Date.now()-startedAt,requestedWaitMs);
      identity(adapter,input);
      const current=await readPage(state.page);
      observation.samples.push({at:new Date().toISOString(),elapsedMs,hasLock:current.hasLock,lockedMatches:current.lockedMatches,
        focus:current.focus,visibility:current.visibility,viewport:current.viewport,cloudInterrupted:current.cloudInterrupted});
      guard(current,input.expectedViewport,{focus:true,target:true});
      if(state.invalidated)throw Error(state.invalidated);
      if(current.hasLock)unlockedSince=null;
      else unlockedSince??=elapsedMs;
      observation.elapsedMs=elapsedMs;
      if(elapsedMs<=budgetMs&&elapsedMs>=minimumWindowMs&&unlockedSince!==null&&elapsedMs-unlockedSince>=stableForMs){
        observation.status='stable_unlocked';observation.stableUnlockedMs=elapsedMs-unlockedSince;return current;
      }
      if(elapsedMs>=budgetMs){observation.status='not_stably_unlocked';throw Error('SECONDARY_SCOPED_LOCK_NOT_STABLY_RELEASED');}
      const delay=Math.min(intervalMs,budgetMs-elapsedMs);await wait(delay);requestedWaitMs+=delay;
    }
  }
  return async function handle(adapter,rawInput) {
    validate(rawInput);
    const input = structuredClone(rawInput);
    identity(adapter,input);
    let state = adapter[STATE];
    if (state && state.page !== adapter.page) throw Error('SECONDARY_PAGE_REPLACED');
    if (!state) {
      state = adapter[STATE] = {page:adapter.page,epoch:adapter.epoch,launchId:input.secondaryLaunchId,camera:null,cdp:null,viewport:null,busy:false,invalidated:null,heldKey:null};
      state.page.on('framenavigated',frame => { if (frame === state.page.mainFrame()) state.invalidated='SECONDARY_PAGE_NAVIGATED'; });
      state.page.on('close',() => { state.invalidated='SECONDARY_PAGE_CLOSED'; });
    }
    if (state.busy) throw Error('SECONDARY_CONTROL_BUSY');
    if (state.epoch !== adapter.epoch || state.launchId !== input.secondaryLaunchId) throw Error('SECONDARY_CONTROL_SESSION_CHANGED');
    state.busy = true;
    const result = {operation:input.operation,secondaryLaunchId:input.secondaryLaunchId,epoch:input.epoch,
      startedAt:new Date().toISOString(),evidenceBoundary:'Browser input and screenshot evidence; actual game effect requires frame review'};
    try {
      if (input.operation === 'release') {
        result.cleanup = await dispose(state); state.invalidated=null;
        result.diagnostics = await readPage(state.page);
        result.ok = !result.cleanup.releaseError && !result.cleanup.detachError && !result.cleanup.keyReleaseError;
        return result;
      }
      result.before = await readPage(state.page);
      guard(result.before,input.expectedViewport);
      if (['diagnostics','capture'].includes(input.operation)) {
        result.diagnostics=result.before;
        result.camera=state.camera?.getState() || null;
        result.invalidated=state.invalidated;
        result.heldKey=state.heldKey;
        if (input.operation === 'capture') result.frame=await capture(state.page,result.before);
      } else {
        if (state.invalidated) throw Error(state.invalidated+'; release required');
        if (state.heldKey) throw Error('SECONDARY_KEY_RELEASE_UNCONFIRMED; release required');
        guard(result.before,input.expectedViewport,{focus:input.operation!=='arm' && input.operation!=='turnScoped' && !(input.operation==='prepare' && input.activate===true),target:true});
        if (CAMERA_OPS.has(input.operation)) {
          if (state.viewport && state.viewport.some((n,i)=>n!==input.expectedViewport[i])) throw Error('SECONDARY_CAMERA_VIEWPORT_CHANGED; release required');
          if (!state.camera) {
            if (!['arm','prepare','turnScoped'].includes(input.operation)) throw Error('SECONDARY_CAMERA_NOT_PREPARED');
            state.cdp=await state.page.context().newCDPSession(state.page);
            const {createCameraController}=await loadCamera();
            state.viewport=[...input.expectedViewport];
            const capability={send:async(method,params)=>{
              identity(adapter,input);
              if (state.page !== adapter.page || state.invalidated) throw Error('SECONDARY_PAGE_CHANGED');
              if (method === 'Input.dispatchMouseEvent' || method === 'Page.bringToFront') {
                guard(await readPage(state.page),state.viewport,{target:true});
              }
              return state.cdp.send(method,params);
            }};
            state.camera=createCameraController(capability,{expectedOrigin:ORIGIN,selector:SELECTOR,viewport:state.viewport});
          }
          if (input.operation==='turnScoped') {
            // Keep the normal probe and per-step checks. Only the ownership
            // interval changes: no screenshot or caller review while locked.
            const scopedStartedAt=Date.now();
            result.scoped={status:'preparing',startedAt:new Date(scopedStartedAt).toISOString()};
            try {
              result.scoped.prepare=await state.camera.prepare({activate:true});
              result.scoped.status='turning';
              result.control=await state.camera.turn({dx:input.dx,dy:input.dy ?? 0,steps:input.steps ?? 4});
              result.scoped.turn=result.control;
              result.scoped.status='input_returned_unreviewed';
              result.cameraBeforeRelease=state.camera.getState();
            } catch(error) {
              result.scoped.failurePhase=result.scoped.status;
              result.scoped.status='failed';
              throw error;
            } finally {
              try { result.cameraTrace=state.camera.getTrace(); } catch(traceError) { result.traceError=traceError.message; }
              result.scopedCleanup=await dispose(state);
              result.scoped.finishedAt=new Date().toISOString();
              result.scoped.durationMs=Date.now()-scopedStartedAt;
              result.scoped.released=!!result.scopedCleanup.release?.released && !result.scopedCleanup.releaseError;
            }
            if(result.scopedCleanup.releaseError||result.scopedCleanup.detachError||result.scopedCleanup.keyReleaseError||!result.scoped.released){result.scoped.status='release_failed';throw Error('SECONDARY_SCOPED_RELEASE_UNCONFIRMED');}
            result.scoped.status='observing_release';
            try {
              await observeReleased(adapter,state,input,result);
              result.scoped.stableReleased=true;
              result.scoped.status='input_returned_unreviewed';
            } catch(error) {
              result.scoped.stableReleased=false;result.scoped.status='release_not_stable';
              if(result.releaseObservation?.status==='observing')result.releaseObservation.status='observation_failed';
              throw error;
            }
          } else if (input.operation==='prepare') result.control=await state.camera.prepare({activate:input.activate===true});
          else if (['turn','planTurn'].includes(input.operation)) result.control=await state.camera[input.operation]({dx:input.dx,dy:input.dy ?? 0,steps:input.steps ?? 4});
          else result.control=await state.camera.arm();
          result.camera=state.camera?.getState() || null;
        } else if (input.operation==='anchor') {
          if (!state.camera || state.camera.getState().state!=='armed' || !state.cdp) throw Error('SECONDARY_ARM_REQUIRED');
          const before=await readPage(state.page),rect=before.targetRect;
          guard(before,input.expectedViewport,{focus:true,target:true});
          if (before.hasLock) throw Error('SECONDARY_ANCHOR_REQUIRES_UNLOCKED_PAGE');
          if (input.x<Math.max(0,rect.left)||input.y<Math.max(0,rect.top)||input.x>=Math.min(before.viewport[0],rect.right)||input.y>=Math.min(before.viewport[1],rect.bottom)) throw Error('SECONDARY_ANCHOR_OUTSIDE_TARGET');
          const witness='__secondaryAnchor_'+randomUUID().replaceAll('-','');
          try {
            await state.page.evaluate(({key,origin,viewport})=>{
              if(location.origin!==origin||innerWidth!==viewport[0]||innerHeight!==viewport[1]||!document.hasFocus()||document.visibilityState!=='visible'||document.pointerLockElement)throw Error('SECONDARY_ANCHOR_PRECONDITION_CHANGED');
              const probe={events:[]};probe.listener=e=>probe.events.push({trusted:e.isTrusted,x:e.clientX,y:e.clientY,buttons:e.buttons,unlocked:!document.pointerLockElement});
              window[key]=probe;document.addEventListener('mousemove',probe.listener,true);
            },{key:witness,origin:ORIGIN,viewport:input.expectedViewport});
            const current=await readPage(state.page);
            guard(current,input.expectedViewport,{focus:true,target:true});
            if(current.hasLock)throw Error('SECONDARY_ANCHOR_REQUIRES_UNLOCKED_PAGE');
            identity(adapter,input);
            if(state.invalidated||state.page!==adapter.page)throw Error('SECONDARY_PAGE_CHANGED');
            await state.cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:input.x,y:input.y,button:'none',buttons:0});
            const events=await state.page.evaluate(key=>window[key]?.events||[],witness);
            if(events.length!==1||!events[0].trusted||!events[0].unlocked||events[0].buttons!==0||events[0].x!==input.x||events[0].y!==input.y)throw Error('SECONDARY_ANCHOR_EVENT_NOT_CONFIRMED');
            result.control={x:input.x,y:input.y,events,coordinateSpace:'viewport-css-pixels',unlockedOriginObserved:true};
          } finally {
            await state.page.evaluate(key=>{const probe=window[key];if(probe){document.removeEventListener('mousemove',probe.listener,true);delete window[key];}},witness).catch(()=>{});
          }
        } else {
          await state.page.evaluate(selector=>document.querySelector(selector)?.focus({preventScroll:true}),SELECTOR);
          guard(await readPage(state.page),input.expectedViewport,{focus:true,target:true});
          identity(adapter,input);
          if(state.invalidated||state.page!==adapter.page)throw Error('SECONDARY_PAGE_CHANGED');
          let keyError;
          state.heldKey=input.key;
          try { await state.page.keyboard.down(input.key); await wait(input.holdMs ?? 120); }
          catch (error) { keyError=error; }
          finally {
            try { await state.page.keyboard.up(input.key); state.heldKey=null; }
            catch (error) { keyError ||= error; result.keyReleaseError=error.message; }
          }
          if (keyError) throw keyError;
          result.control={key:input.key,holdMs:input.holdMs ?? 120,released:true};
        }
        identity(adapter,input);
        result.diagnostics=await readPage(state.page);
        guard(result.diagnostics,input.expectedViewport,{focus:input.operation!=='arm',target:true});
        if (input.operation!=='planTurn') result.frame=await capture(state.page,result.diagnostics);
      }
      const after=await readPage(state.page);
      guard(after,result.diagnostics.viewport);
      if(input.operation==='turnScoped'&&after.hasLock){
        result.scoped.stableReleased=false;result.scoped.status='release_not_stable';
        result.releaseObservation.status='relocked_after_stability';
        throw Error('SECONDARY_SCOPED_RELOCKED_AFTER_STABILITY');
      }
      result.diagnostics=after;
      result.ok=true;
      return result;
    } catch (error) {
      result.ok=false; result.error=error.message;
      if(state.camera)result.cameraTrace=state.camera.getTrace();
      // These operations own no held mouse buttons. Release only our controller's
      // lock; never send guessed key/button releases or retry failed movement.
      result.cleanup=INPUT_OPS.has(input.operation) && error.code!=='VIEWPORT_BOUNDARY' ? await dispose(state) : {skipped:'no-input-failure'};
      try { result.diagnostics=await readPage(state.page); } catch (diagnosticError) { result.diagnosticsError=diagnosticError.message; }
      if(INPUT_OPS.has(input.operation)&&result.diagnostics?.origin===ORIGIN) {
        try { result.frame=await capture(state.page,result.diagnostics); } catch(captureError) { result.captureError=captureError.message; }
      }
      return result;
    } finally { result.finishedAt=new Date().toISOString(); state.busy=false; }
  };
}

module.exports={handle:createHandler(),createHandler};
