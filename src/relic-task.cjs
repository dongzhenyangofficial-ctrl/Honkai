const fs = require('node:fs/promises');
const path = require('node:path');
const directory = path.join(require('./data-root.cjs'),'artifacts/relic');
async function observe(adapter,{fresh=false}={}) {
  const startedAt=Date.now();
  const cached=require('./poll-policy.cjs').take(adapter);if(!fresh&&cached)return cached;
  await fs.mkdir(directory, { recursive: true });
  const observation = await adapter.observe();
  require('./saved-phone.cjs').apply(adapter,observation,await require('./live-relic-settings.cjs').read());
  await require('./daily-clock.cjs').observe(adapter,observation);
  const name = String(Date.now());
  observation.screenshot = path.join(directory, name + '.png');
  await fs.copyFile(path.join(adapter.directory, 'latest.png'), observation.screenshot);
  if(adapter.visionVersion!=='navigation-check-v1'){adapter.relicVisionWorker?.close();adapter.relicVisionWorker=null;adapter.visionVersion='navigation-check-v1';}
  adapter.relicVisionWorker??=new (require('./ocr-client.cjs').OcrClient)('relic-vision.py');
  const visionAt=Date.now();
  observation.relicVision = await adapter.relicVisionWorker.read(observation.screenshot);
  observation.timing??={};observation.timing.iconsMs=Date.now()-visionAt;
  observation.quality=require('./frame-quality.cjs').assess(observation);
  observation.timing.observationMs=Date.now()-startedAt;
  await fs.writeFile(path.join(directory, name + '.json'), JSON.stringify(observation, null, 2));
  await fs.writeFile(path.join(directory, 'latest.json'), JSON.stringify(observation, null, 2));
  return observation;
}
async function handle(adapter, input) {
  if(input.action==='secondary_control'){delete require.cache[require.resolve('./secondary-game-control.cjs')];return require('./secondary-game-control.cjs').handle(adapter,input);}
  if(input.action==='minigame'){delete require.cache[require.resolve('./minigame-control.cjs')];return require('./minigame-control.cjs').handle(adapter,input);}
  require('./dev-reload.cjs')();
  if(input.action&&!['observe','cloud_exit','daily_attempt_status','daily_begin','restore_daily_deadline'].includes(input.action))
    require('./daily-clock.cjs').check(adapter);
  const stages={ensure_scene:'login',commission_tick:'commission',tick:'relic',activity_tick:'activity'};
  if(stages[input.action])return require('./daily-recovery.cjs').run({adapter,stage:stages[input.action],
    execute:()=>handleCore(adapter,input),io:{observe:a=>observe(a,{fresh:true}),handle}});
  return handleCore(adapter,input);
}
async function handleCore(adapter, input) {
  if(input.action==='login_audit'){delete require.cache[require.resolve('./login-audit.cjs')];return require('./login-audit.cjs').run(adapter,input.mode);}
  if(input.action==='login_diagnostics'){
    const frame=adapter.loginFrame();if(!frame)return {login:false};
    return {login:true,smsRequested:adapter.smsRequested,smsResult:adapter.smsResult,dom:await frame.evaluate(()=>({text:document.body.innerText.replace(/\d{6,}/g,'[redacted]'),buttons:[...document.querySelectorAll('button,a,span')].filter(e=>/获取验证码/.test(e.textContent)&&e.textContent.length<30).map(e=>({tag:e.tagName,cls:e.className,html:e.outerHTML})),frames:[...document.querySelectorAll('iframe')].map(e=>({title:e.title,visible:!!e.getClientRects().length}))}))};
  }
  if(input.action==='reconnect_stream')return require('./stream-recovery.cjs').reconnect(adapter,input,observe);
  if(input.action==='input_diagnostics')return {latestObservationId:adapter.latest?.id,observedAt:adapter.latest?.observedAt,...await adapter.page.evaluate(()=>({focused:document.hasFocus(),visibility:document.visibilityState,activeTag:document.activeElement?.tagName,hit:[32,720].map(x=>{const e=document.elementFromPoint(x,54);return {tag:e?.tagName,cls:e?.className};}),viewport:{width:innerWidth,height:innerHeight},canvases:[...document.querySelectorAll('canvas')].map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};})}))};
  if(input.action==='restore_daily_deadline'){
    if(!Number.isFinite(input.deadline)||input.deadline<=Date.now())throw Error('INVALID_DEADLINE');
    await require('./daily-clock.cjs').arm(adapter,input.deadline-1200000,input.deadline);return {deadline:input.deadline};
  }
  if(input.action==='activity_initialize'||input.action==='activity_tick'){
    const w=require('./activity-workflow.cjs');return input.action==='activity_initialize'?w.initialize():w.tick(adapter,{observe,handle});
  }
  if(input.action==='daily_attempt_status')return require('./daily-attempt.cjs').status(adapter);
  if(input.action==='daily_begin')return require('./daily-attempt.cjs').begin(adapter,input);
  if(input.action==='daily_finish')return require('./daily-clock.cjs').finish(adapter);
  if(input.action==='cloud_exit'){
    delete require.cache[require.resolve('./cloud-session-exit.cjs')];
    return require('./cloud-session-exit.cjs').exit(adapter,{directory:path.join(require('./data-root.cjs'),'artifacts/daily')});
  }
  if(input.action==='login_input'){
    const o=await observe(adapter,{fresh:true});
    if(!['login','sms_wait','code_rejected'].includes(o.screens?.[0]?.name))throw Error('NOT_ON_LOGIN_SCREEN');
    if(input.phone){if(o.screens[0].name!=='login')throw Error('验证码已发送，请输入验证码');if(adapter.smsRequested){if(adapter.smsResult?.status!=='unconfirmed'||Date.now()-(adapter.smsAttemptAt||0)<60000)throw Error(adapter.smsResult?.message||'验证码请求已提交，请勿重复发送');adapter.smsRequested=false;}adapter.setPhone(input.phone);await handle(adapter,{action:'login_action',loginAction:'request_sms'});return {accepted:true,...adapter.smsResult};}
    if(input.code){adapter.setCode(input.code);adapter.smsSent=true;}
    return {accepted:true};
  }
  if(input.action==='ensure_scene'){
    const o=await observe(adapter),screen=o.screens?.[0]?.name;
    if(await require('./monthly.cjs').step(adapter,o,{handle}))return {ready:false,screen:'monthly',monthlyPending:true};
    if(screen==='world')return {ready:true};
    // Preserve-progress menus belong to the recovery agent, not generic Escape
    // cleanup. A fresh screenshot is validated again before any confirmation.
    if(Object.keys(require('./preserve-progress.cjs').contracts(o,{stage:'login'})).length)
      return {ready:false,screen:screen||'unknown',observation:o,recoveryReason:'preserve_progress_exit'};
    const gate=adapter.entryGuard||={status:'running'};gate.status=['login','sms_wait','code_rejected'].includes(screen)?'needs_input':'running';
    if(!require('./runtime-guard.cjs').check(gate,o,screen||'unknown'))throw Error(gate.error);
    const action=require('./login-states.cjs').LOGIN_ACTIONS[screen];
    const permitted=action==='request_sms'?o.facts?.phoneAvailable:action==='submit_code'?o.facts?.codeAvailable:!!action;
    if(permitted){try{await handle(adapter,{action:'login_action',loginAction:action});}catch(e){if(e.message!=='ACTION_PRECONDITION_CHANGED')throw e;}}
    else if(['login','sms_wait','code_rejected'].includes(screen))return {ready:false,screen,inputRequired:true,message:adapter.smsResult?.message};
    else if(['guide','guide_index','details','team','support','roster','other_menu','battle_pause'].includes(require('./relic-workflow.cjs').recognize(o).screen)||require('./commission-workflow.cjs').recognize(o)==='commission'||o.targets.some(t=>['获得物品','好友'].includes(t.label)))await handle(adapter,{action:'key',key:'Escape',observationId:o.id,reason:'daily-return-to-world'});
    return {ready:false,screen};
  }
  if(input.action==='commission_initialize'||input.action==='commission_tick'){
    const file=require.resolve('./commission-workflow.cjs');delete require.cache[file];const workflow=require(file);
    return input.action==='commission_initialize'?workflow.initialize(input.resume):workflow.tick(adapter,{observe,handle});
  }
  if (['tick', 'initialize', 'configure', 'pause','input'].includes(input.action)) {
    const file = require.resolve('./relic-workflow.cjs'); delete require.cache[file];
    const workflow = require(file);
    if(input.action==='input')return workflow.input(adapter,input);
    return input.action === 'tick' ? workflow.tick(adapter, { observe, handle }) : input.action === 'pause' ? workflow.pause() : input.action === 'configure' ? workflow.configure(input) : workflow.initialize(adapter, input);
  }
  if (!input.action || input.action === 'observe') return observe(adapter);
  await require('./runner-lifecycle.cjs').allowed();
  if(input.deadline&&Date.now()>=input.deadline)throw Error('TOTAL_RUN_TIMEOUT');
  if(input.action==='login_action'){
    const {ACTIONS}=require('./workflow.cjs');
    if(!ACTIONS[input.loginAction]||ACTIONS[input.loginAction].simulationOnly)throw Error('LOGIN_ACTION_NOT_ALLOWED');
    const fresh=await observe(adapter,{fresh:true});
    if(!ACTIONS[input.loginAction].from.includes(fresh.screens?.[0]?.name))throw Error('ACTION_PRECONDITION_CHANGED');
    // Reload login behavior without replacing the live browser, its session or ledger.
    const adapterModule=require.resolve('./browser-adapter.cjs');delete require.cache[adapterModule];
    require('./daily-clock.cjs').check(adapter);
    const result=await require(adapterModule).BrowserAdapter.prototype.execute.call(adapter,{id:require('node:crypto').randomUUID(),action:input.loginAction,epoch:fresh.epoch,observationId:fresh.id});
    if(!['applied','duplicate'].includes(result.status))throw Error('ACTION_PRECONDITION_CHANGED');
    return result;
  }
  let o = adapter.latest;
  const actionStartedAt=Date.now(),actionTiming={};
  if (!o || input.observationId !== o.id || Date.now() - o.observedAt > 60000) throw new Error('STALE_OBSERVATION');
  const size = await adapter.page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  if (size.width !== o.size.width || size.height !== o.size.height) throw new Error('VIEWPORT_CHANGED');
  if (!input.reason) throw new Error('ACTION_REASON_REQUIRED');
  const preservedNavigation=['leave_preserving_progress','confirm_preserved_exit'].includes(input.intent);
  if(preservedNavigation){
    o=await observe(adapter,{fresh:true});
    const contract=require('./preserve-progress.cjs').contracts(o,{stage:'login'})[input.intent];
    const command={action:input.action,label:input.label,intent:input.intent,requiredLabels:input.requiredLabels};
    if(!contract||JSON.stringify(contract.command)!==JSON.stringify(command))throw Error('PRESERVED_EXIT_PRECONDITION_CHANGED');
  }
  if (input.requiredLabels || input.requireScreen || input.requireAutoOn || input.requireAutoOff || input.requireSpeedOff) {
    // Preserve-progress actions already obtained and checked a full fresh
    // contract. Do not replace it with a later frame checked only by labels.
    if(!preservedNavigation&&(input.intent==='recheck_start'||input.requireScreen||require('./poll-policy.cjs').needsFresh(input,o))){
      const reused=input.intent!=='recheck_start'&&await require('./navigation-check.cjs').unchanged(adapter,input,o);
      if(!reused)o = await observe(adapter,{fresh:true});
      actionTiming.navigationReused=reused;
    }
    if(o.quality?.usable===false)throw new Error('ACTION_PRECONDITION_CHANGED');
    if(input.intent==='recheck_start'&&require('./relic-workflow.cjs').recognize(o).screen!=='team')throw Error('ACTION_PRECONDITION_CHANGED');
    if(input.requireScreen&&require('./commission-workflow.cjs').recognize(o)!==input.requireScreen)throw Error('ACTION_PRECONDITION_CHANGED');
    if (input.requiredLabels?.some(label => !o.targets.some(t => t.label === label))) throw new Error('ACTION_PRECONDITION_CHANGED');
    if(input.monthlyPhase){
      const target=require('./monthly.cjs').claimTarget(o,input.monthlyPhase);
      if(!target)throw Error('ACTION_PRECONDITION_CHANGED');
      Object.assign(input,target);
    }
    if(input.requireSupportSelected&&!require('./relic-support.cjs').selected(o))throw Error('ACTION_PRECONDITION_CHANGED');
    if(input.requireAutoOn){if(o.relicVision.auto!=='on'||o.relicVision.speed!=='off'||!o.targets.some(t=>/\d+\/\d+$/.test(t.label)&&t.y<o.size.height*.1&&t.x<o.size.width*.2))throw Error('AUTO_ON_PRECONDITION_CHANGED');input.x=o.relicVision.autoTarget.x;input.y=o.relicVision.autoTarget.y;}
    if(input.requireSpeedOff){if(o.relicVision.speed!=='off'||o.relicVision.auto!=='off'||!o.targets.some(t=>/\d+\/\d+$/.test(t.label)&&t.y<o.size.height*.1&&t.x<o.size.width*.2))throw Error('SPEED_OFF_PRECONDITION_CHANGED');input.x=o.relicVision.speedTarget.x;input.y=o.relicVision.speedTarget.y;}
    if (input.requireAutoOff) {
      if (o.relicVision.auto !== 'off' || !o.targets.some(t => /\d+\/\d+$/.test(t.label) && t.y < o.size.height*.1 && t.x < o.size.width*.2)) throw new Error('AUTO_OFF_PRECONDITION_CHANGED');
      input.x = o.relicVision.autoTarget.x; input.y = o.relicVision.autoTarget.y;
    }
  }
  const currentSize=await adapter.page.evaluate(()=>({width:innerWidth,height:innerHeight}));
  if(o.viewportStable===false||currentSize.width!==o.size.width||currentSize.height!==o.size.height)throw Error('VIEWPORT_CHANGED');
  if(input.intent==='open_phone'){
    await adapter.page.evaluate(()=>document.exitPointerLock?.());
    await adapter.page.waitForFunction(()=>!document.pointerLockElement,{},{timeout:1500});
  }
  const inputFocus=await adapter.page.evaluate(()=>{document.querySelector('.game-player__event-layer')?.focus({preventScroll:true});return {focused:document.hasFocus(),visibility:document.visibilityState,pointerLocked:!!document.pointerLockElement};});
  actionTiming.precheckMs=Date.now()-actionStartedAt;
  await fs.appendFile(path.join(directory, 'actions.jsonl'), JSON.stringify({ time: new Date().toISOString(), ...input,inputFocus,timing:actionTiming }) + '\n');
  const inputAt=Date.now();
  await require('./runner-lifecycle.cjs').allowed();
  require('./daily-clock.cjs').check(adapter);
  if(input.deadline&&Date.now()>=input.deadline)throw Error('TOTAL_RUN_TIMEOUT');
  if (input.action === 'key' && ['Escape', 'F4', 'F2', 'v', 'V', 'm'].includes(input.key)) {await adapter.page.keyboard.down(input.key);await adapter.wait(120);await adapter.page.keyboard.up(input.key);}
  else if (input.action === 'click') {
    if(input.activityGift){
      const f=require('./activity-workflow.cjs').facts(o),t=o.targets.find(t=>t.label===String(input.activityGift)&&t.x>f.left+400*f.s&&Math.abs(t.y-(f.top+270*f.s))<20*f.s);
      if(f.screen!=='activity'||f.value===null||f.value<input.activityGift||!t||o.relicVision?.activityGifts&&!o.relicVision.activityGifts.some(g=>g.value===input.activityGift&&g.claimable))throw Error('ACTION_PRECONDITION_CHANGED');input.x=t.x;input.y=t.y-34*f.s;
    }
    const row = input.rowLabel && o.targets.find(t=>t.label===input.rowLabel);
    const target = input.firstClaim?require('./activity-workflow.cjs').facts(o).claim:input.rowLabel ? row && o.targets.find(t=>t.label===input.label&&t.x>row.x&&Math.abs(t.y-row.y)<o.size.height*.04) : input.label ? o.targets.find(t => t.label === input.label) : input;
    if (target?.source === 'dom') await adapter.page.getByText(target.label,{exact:true}).click({timeout:5000});
    else {
      if (!target || !(target.x >= 0 && target.y >= 0 && target.x < size.width && target.y < size.height)) throw new Error('TARGET_MISSING');
      await adapter.page.mouse.move(target.x,target.y);await adapter.page.mouse.down();await adapter.wait(120);await adapter.page.mouse.up();
    }
  } else if (input.action === 'drag') {
    for (const p of [input.from, input.to]) if (!(p.x >= 0 && p.x < size.width && p.y >= 0 && p.y < size.height)) throw new Error('INVALID_DRAG');
    await adapter.page.mouse.move(input.from.x,input.from.y); await adapter.wait(150);
    await adapter.page.mouse.down(); await adapter.wait(150);
    for(let step=1;step<=15;step++){
      await adapter.page.mouse.move(input.from.x+(input.to.x-input.from.x)*step/15,input.from.y+(input.to.y-input.from.y)*step/15);
      await adapter.wait(25);
    }
    await adapter.wait(150); await adapter.page.mouse.up();
  } else if (input.action === 'scroll') {
    if (!(input.x >= 0 && input.x < size.width && input.y >= 0 && input.y < size.height && Math.abs(input.delta) <= 800)) throw new Error('INVALID_SCROLL');
    await adapter.page.mouse.move(input.x, input.y);
    for (let i = 0; i < Math.min(12, Math.max(1, input.count || 1)); i++) { await adapter.page.mouse.wheel(0, input.delta); await adapter.wait(120); }
  } else throw new Error('ACTION_NOT_ALLOWED');
  await adapter.wait(120);
  actionTiming.inputAndSettleMs=Date.now()-inputAt;
  const postAt=Date.now(),next=await observe(adapter,{fresh:true});
  actionTiming.postObserveMs=Date.now()-postAt;actionTiming.totalMs=Date.now()-actionStartedAt;
  await fs.appendFile(path.join(directory,'performance.jsonl'),JSON.stringify({time:new Date().toISOString(),action:input.action,label:input.label,key:input.key,observationId:next.id,...actionTiming})+'\n');
  adapter.nextTaskObservation=next;return next;
}
module.exports = { handle, observe };
