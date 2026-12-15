// Bound CDP capability only. Browser event verification does not prove game camera motion.
export function createCameraController(cdp, { expectedOrigin, selector, viewport } = {}) {
  if (!cdp || typeof cdp.send !== 'function') throw new Error('A caller-verified cdp.send is required');
  let parsedOrigin;
  try { parsedOrigin = new URL(expectedOrigin); } catch { throw new Error('A valid expectedOrigin is required'); }
  if (!['http:', 'https:'].includes(parsedOrigin.protocol) || parsedOrigin.origin !== expectedOrigin) {
    throw new Error('expectedOrigin must be an exact HTTP(S) origin without a path');
  }
  if (typeof selector !== 'string' || !selector.trim() || selector.length > 1024) throw new Error('A target selector is required');
  if (!Array.isArray(viewport) || viewport.length !== 2 || !viewport.every(n => Number.isInteger(n) && n > 0 && n <= 16384)) {
    throw new Error('viewport must contain two positive integer dimensions');
  }
  const [width, height] = viewport;
  const probeKey = '__cameraProbe_' + Date.now() + '_' + Math.random().toString(36).slice(2);
  const selectorJS = JSON.stringify(selector);
  const keyJS = JSON.stringify(probeKey);
  const originJS = JSON.stringify(expectedOrigin);
  const exitLockJS = `await new Promise((resolve,reject) => {
    const original = document.pointerLockElement;
    let timer;
    const cleanup = () => { clearTimeout(timer); document.removeEventListener('pointerlockchange',changed); };
    const done = () => { cleanup(); resolve(); };
    const changed = () => { if (document.pointerLockElement !== original) done(); };
    document.addEventListener('pointerlockchange',changed);
    timer = setTimeout(done,1000);
    try { document.exitPointerLock(); changed(); } catch (error) { cleanup(); reject(error); }
  });`;
  let state = 'unprepared';
  let busy = false;
  let ownsLock = false;
  let position = null;
  let reportedClient = null;
  let lastSeq = null;
  let lockEpoch = null;
  const trace = [];
  const coordinateContract = {
    coordinateSpace:'viewport-css-pixels',positiveDx:'pointer-right',positiveDy:'pointer-down',
    cameraAngleKnown:false,angleNote:'Pointer displacement is not a world heading or calibrated game camera angle',
  };

  async function evaluate(expression, extra = {}) {
    const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, ...extra });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Browser evaluation failed');
    if (!result.result || !('value' in result.result)) throw new Error('Browser evaluation returned no value');
    return result.result.value;
  }

  async function observe() {
    return evaluate(`(() => {
      const element = document.querySelector(${selectorJS});
      const rect = element?.getBoundingClientRect();
      const style = element ? getComputedStyle(element) : null;
      const probe = window[${keyJS}];
      return { origin: location.origin, viewport: [innerWidth, innerHeight],
        focus: document.hasFocus(), visibility: document.visibilityState,
        visible: !!element && element.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && Number(style.opacity) !== 0,
        rect: rect ? {left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom} : null,
        hasLock: !!document.pointerLockElement,
        lockedMatches: !!element && document.pointerLockElement === element,
        probe: probe ? {seq:probe.seq,lockEpoch:probe.lockEpoch,anchor:probe.anchor,events:probe.events.slice()} : null };
    })()`);
  }

  function validateObservation(observation, requireLock = false, requireFocus = true) {
    if (observation.origin !== expectedOrigin) throw new Error('Origin changed; prepare required');
    if (observation.viewport?.[0] !== width || observation.viewport?.[1] !== height) throw new Error('Viewport changed; prepare required');
    if (requireFocus && (!observation.focus || observation.visibility !== 'visible')) throw new Error('Page is not focused and visible; prepare required');
    if (!observation.visible || !observation.rect) throw new Error('Target element is not visible');
    const r = observation.rect;
    if (![r.left, r.top, r.right, r.bottom].every(Number.isFinite) || Math.max(0, r.left) >= Math.min(width, r.right) || Math.max(0, r.top) >= Math.min(height, r.bottom)) {
      throw new Error('Target element has no visible viewport area');
    }
    if (requireLock && (!observation.lockedMatches || !observation.probe)) throw new Error('Pointer lock or event probe lost; prepare required');
  }

  function recordObservation(entry, phase, observation) {
    entry.observations.push({phase,at:new Date().toISOString(),origin:observation.origin,
      viewport:observation.viewport,focus:observation.focus,visibility:observation.visibility,
      hasLock:observation.hasLock,lockedMatches:observation.lockedMatches,
      probeSeq:observation.probe?.seq ?? null,lockEpoch:observation.probe?.lockEpoch ?? null,
      expectedProbeSeq:lastSeq,expectedLockEpoch:lockEpoch,
      probeEvents:observation.probe ? structuredClone(observation.probe.events) : null,
      anchor:observation.probe?.anchor ? {...observation.probe.anchor} : null});
  }

  function eventsSince(probe, sequence) {
    const events = probe.events.filter(event => event.seq > sequence);
    if (!Number.isInteger(sequence) || probe.seq < sequence || events.length !== probe.seq-sequence ||
      events.some((event,index) => event.seq !== sequence+index+1)) {
      throw new Error('Mouse event history missing or reset; prepare required');
    }
    return events;
  }

  function isRedundantLockedNotification(event) {
    return event.type === 'pointerlockchange' && event.isTrusted && event.redundant === true &&
      event.hasLock && event.lockedMatches && event.previousHasLock && event.previousLockedMatches;
  }

  function isRedundantLockedMouseNotification(event, client) {
    // Locked client coordinates do not locate the CDP cursor, but an unchanged
    // report with zero relative motion cannot change its verified position.
    return !!client && event.type === 'mousemove' && event.isTrusted &&
      event.movementX === 0 && event.movementY === 0 && event.buttons === 0 &&
      event.hasLock && event.lockedMatches && event.previousHasLock && event.previousLockedMatches &&
      event.lockChanged === false && event.clientX === client.x && event.clientY === client.y;
  }

  function unchangedSince(probe, sequence, epoch, client = reportedClient) {
    return probe.lockEpoch === epoch && eventsSince(probe,sequence).every(event =>
      isRedundantLockedNotification(event) || isRedundantLockedMouseNotification(event,client));
  }

  async function installProbe() {
    await evaluate(`(() => {
      if (location.origin !== ${originJS} || innerWidth !== ${width} || innerHeight !== ${height}) throw new Error('Page changed before arming');
      const old = window[${keyJS}];
      if (old) for (const type of old.types || ['mousemove']) document.removeEventListener(type,old.listener,true);
      const probe = {seq:0,lockEpoch:0,anchor:null,events:[],lockElement:document.pointerLockElement,hasLock:!!document.pointerLockElement,
        lockedMatches:!!document.pointerLockElement && document.pointerLockElement === document.querySelector(${selectorJS}),
        types:['mousemove','mousedown','mouseup','pointerlockchange']};
      probe.listener = event => {
        const hasLock = !!document.pointerLockElement;
        const lockedMatches = hasLock && document.pointerLockElement === document.querySelector(${selectorJS});
        const previousHasLock = probe.hasLock;
        const previousLockedMatches = probe.lockedMatches;
        const lockChanged = probe.lockElement !== document.pointerLockElement;
        if (lockChanged) probe.lockEpoch++;
        const entry = {seq:++probe.seq,type:event.type,isTrusted:event.isTrusted,movementX:event.movementX ?? null,
          movementY:event.movementY ?? null,buttons:event.buttons ?? null,clientX:event.clientX ?? null,clientY:event.clientY ?? null,
          hasLock,lockedMatches,previousHasLock,previousLockedMatches,lockChanged,
          redundant:event.type === 'pointerlockchange' && !lockChanged};
        probe.events.push(entry);
        if (probe.events.length > 64) probe.events.shift();
        if (event.type === 'pointerlockchange') {
          // The game SDK may emit an unlocked notification after a menu click
          // while it was already unlocked. Only an actual release invalidates it.
          if ((previousHasLock && !hasLock) || (hasLock && !lockedMatches)) probe.anchor = null;
        } else if (hasLock) {
          // Locked clientX/Y are frozen and cannot establish an absolute CDP origin.
          if (event.type === 'mousemove' || event.type === 'mousedown') probe.anchor = null;
        } else if (event.isTrusted && document.hasFocus() && document.visibilityState === 'visible'
          && location.origin === ${originJS} && innerWidth === ${width} && innerHeight === ${height}
          && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
          && event.clientX >= 0 && event.clientX < ${width} && event.clientY >= 0 && event.clientY < ${height}) {
          probe.anchor = {x:event.clientX,y:event.clientY,buttons:event.buttons,seq:entry.seq,origin:location.origin,viewport:[innerWidth,innerHeight]};
        }
        probe.hasLock = hasLock;
        probe.lockedMatches = lockedMatches;
        probe.lockElement = document.pointerLockElement;
      };
      window[${keyJS}] = probe;
      for (const type of probe.types) document.addEventListener(type,probe.listener,true);
      return true;
    })()`);
  }

  async function arm() {
    return run('arm', async () => {
      const observation = await observe();
      validateObservation(observation, false, false);
      await installProbe();
      position = null;
      reportedClient = null;
      lastSeq = null;
      lockEpoch = null;
      state = 'armed';
      return {state,hasLock:observation.hasLock,awaitingTrustedUnlockedOrigin:true};
    });
  }

  async function run(operation, action) {
    if (busy) throw new Error('Camera operation already in progress');
    busy = true;
    const entry = { operation, startedAt: new Date().toISOString(), status: 'running', steps: [],observations:[],
      ...coordinateContract,
      evidenceBoundary: 'Browser events only; actual game frames must verify camera movement' };
    trace.push(entry);
    let result;
    try {
      result = await action(entry);
      entry.status = 'passed';
    } catch (error) {
      state = 'unknown';
      position = null;
      reportedClient = null;
      lastSeq = null;
      lockEpoch = null;
      entry.status = 'failed';
      entry.error = String(error.message || error);
      throw error;
    } finally {
      entry.endedAt = new Date().toISOString();
      busy = false;
    }
    return { ...result, trace: structuredClone(entry) };
  }

  async function prepare({ activate = true } = {}) {
    if (typeof activate !== 'boolean') throw new Error('activate must be boolean');
    return run('prepare', async entry => {
      const previous = state === 'ready' && position ? {position:{...position},reportedClient,lastSeq,lockEpoch} : null;
      state = 'unknown';
      position = null;
      reportedClient = null;
      let observation = await observe();
      recordObservation(entry,'before-activation',observation);
      validateObservation(observation,false,false);
      entry.activationRequested = activate;
      // Retain the live-accepted Chrome activation path by default: hasFocus
      // alone did not establish browser Pointer Lock permission in that run.
      // The explicit false option requires an already accepted foreground page.
      if (activate) {
        await cdp.send('Page.bringToFront', {});
        observation = await observe();
        recordObservation(entry,'after-activation',observation);
      }
      validateObservation(observation);
      if (observation.hasLock) {
        if (!observation.lockedMatches) throw new Error('Another element owns pointer lock; leave it unchanged');
        let anchor;
        let client;
        if (previous && observation.probe && unchangedSince(observation.probe,previous.lastSeq,previous.lockEpoch,previous.reportedClient)) {
          anchor = previous.position;
          client = previous.reportedClient;
        } else {
          anchor = observation.probe?.anchor;
          if (!anchor || anchor.buttons !== 0 || anchor.origin !== expectedOrigin || anchor.viewport?.[0] !== width || anchor.viewport?.[1] !== height) {
            throw new Error('Existing pointer lock has no trusted unlocked mouse origin; arm before normal menu interaction, then prepare');
          }
          client = {x:anchor.x,y:anchor.y};
        }
        position = {x:anchor.x,y:anchor.y};
        reportedClient = client;
        lastSeq = observation.probe.seq;
        lockEpoch = observation.probe.lockEpoch;
        ownsLock = true;
        state = 'ready';
        entry.steps.push({phase:'adopt-existing-lock',...position});
        return {state,position:{...position},browserVerified:true,adoptedExistingLock:true};
      }
      ownsLock = false;
      await installProbe();
      observation = await observe();
      recordObservation(entry,'before-origin-move',observation);
      validateObservation(observation);
      if (observation.hasLock) throw new Error('Pointer lock reclaimed before origin movement; no movement sent; inspect the current UI before preparing again');
      const rect = observation.rect;
      const x = Math.floor((Math.max(0, rect.left) + Math.min(width, rect.right)) / 2);
      const y = Math.floor((Math.max(0, rect.top) + Math.min(height, rect.bottom)) / 2);
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x,y,button:'none',buttons:0});
      entry.steps.push({ phase:'unlocked-origin',x,y });
      observation = await observe();
      recordObservation(entry,'after-origin-move',observation);
      validateObservation(observation);
      if (observation.hasLock && !observation.lockedMatches) throw new Error('Another element locked during origin movement; prepare required');
      if (observation.probe?.anchor?.x !== x || observation.probe?.anchor?.y !== y || observation.probe?.anchor?.buttons !== 0) {
        throw new Error('Trusted unlocked origin was not observed or changed during preparation');
      }
      // Set before awaiting: a transport failure may happen after the lock was granted.
      ownsLock = true;
      if (!observation.hasLock) await evaluate(`(async () => {
        if (location.origin !== ${originJS} || innerWidth !== ${width} || innerHeight !== ${height}) throw new Error('Page changed before lock request');
        const element = document.querySelector(${selectorJS});
        if (document.pointerLockElement && document.pointerLockElement !== element) throw new Error('Another element locked before lock request');
        if (typeof element.focus === 'function') element.focus({preventScroll:true});
        await element.requestPointerLock();
        return document.pointerLockElement === element;
      })()`, {userGesture:true,awaitPromise:true});
      observation = await observe();
      recordObservation(entry,'after-lock-request',observation);
      validateObservation(observation, true);
      if (observation.probe.anchor?.x !== x || observation.probe.anchor?.y !== y || observation.probe.anchor?.buttons !== 0) {
        throw new Error('Trusted unlocked origin was not observed or changed during preparation');
      }
      position = {x,y};
      reportedClient = {x,y};
      lastSeq = observation.probe.seq;
      lockEpoch = observation.probe.lockEpoch;
      state = 'ready';
      return { state, position:{...position}, browserVerified:true };
    });
  }

  function displacementBudget() {
    return position ? {minDx:Math.ceil(-position.x),maxDx:Math.ceil(width-position.x)-1,
      minDy:Math.ceil(-position.y),maxDy:Math.ceil(height-position.y)-1} : null;
  }

  function planTurn({ dx, dy = 0, steps = 4 } = {}) {
    if (![dx,dy].every(Number.isInteger) || Math.hypot(dx,dy) > 300 || (dx === 0 && dy === 0)) {
      throw new Error('dx/dy must be integer pixels with a nonzero total distance at most 300');
    }
    if (!Number.isInteger(steps) || steps < 1 || steps > 16) throw new Error('steps must be 1..16');
    if (busy) throw new Error('Camera operation already in progress');
    if (state !== 'ready' || !position) throw new Error('Camera state is not ready; prepare required');
    const from = {...position},to = {x:from.x+dx,y:from.y+dy};
    return {dx,dy,steps,from,to,...coordinateContract,viewport:[width,height],maxVectorPixels:300,
      availableDisplacement:displacementBudget(),withinViewport:to.x>=0&&to.x<width&&to.y>=0&&to.y<height,
      observationBasis:'Last verified position only; turn performs fresh browser checks before input'};
  }

  async function turn(options = {}) {
    const plan = planTurn(options);
    if (!plan.withinViewport) {
      const error = new Error('Turn would leave viewport; no input sent and last verified position preserved');
      error.code = 'VIEWPORT_BOUNDARY';
      error.plan = plan;
      throw error;
    }
    const {dx,dy,steps} = plan;
    return run('turn', async entry => {
      const start = plan.from;
      entry.plan = plan;
      for (let index = 1; index <= steps; index++) {
        const before = await observe();
        recordObservation(entry,`before-step-${index}`,before);
        validateObservation(before, true);
        if (!unchangedSince(before.probe,lastSeq,lockEpoch)) throw new Error('Mouse input or lock changed outside this controller; prepare required');
        lastSeq = before.probe.seq;
        const x = start.x + Math.round(dx * index / steps);
        const y = start.y + Math.round(dy * index / steps);
        const expected = {dx:x-position.x,dy:y-position.y};
        const step = {index,x,y,expected,status:'checking'};
        entry.steps.push(step);
        if (expected.dx === 0 && expected.dy === 0) { step.status = 'no-movement-required'; continue; }
        step.status = 'submitted';
        await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x,y,button:'none',buttons:0});
        const after = await observe();
        recordObservation(entry,`after-step-${index}`,after);
        validateObservation(after, true);
        if (after.probe.lockEpoch !== lockEpoch) throw new Error('Pointer lock changed during movement; prepare required');
        const events = eventsSince(after.probe,before.probe.seq);
        step.events = events;
        const movements = events.filter(event => event.type === 'mousemove');
        if (!movements.length || events.some(event => event.type !== 'mousemove' && !isRedundantLockedNotification(event)) ||
          movements.some(event => !event.isTrusted || event.buttons !== 0 || !event.lockedMatches || !Number.isFinite(event.movementX) || !Number.isFinite(event.movementY))) {
          throw new Error('Missing, untrusted, or interrupted mouse movement evidence; prepare required');
        }
        const actual = movements.reduce((sum,event) => ({dx:sum.dx+event.movementX,dy:sum.dy+event.movementY}),{dx:0,dy:0});
        step.actual = actual;
        for (const axis of ['dx','dy']) {
          if (Math.abs(actual[axis]-expected[axis]) > 1 || (expected[axis] !== 0 && Math.sign(actual[axis]) !== Math.sign(expected[axis]))) {
            throw new Error('Browser mouse movement disagrees with requested movement; prepare required');
          }
        }
        position = {x,y};
        const lastMovement = movements.at(-1);
        reportedClient = Number.isFinite(lastMovement.clientX) && Number.isFinite(lastMovement.clientY)
          ? {x:lastMovement.clientX,y:lastMovement.clientY} : null;
        lastSeq = after.probe.seq;
        step.status = 'browser-event-verified';
      }
      return {state,position:{...position},browserVerified:true};
    });
  }

  async function release() {
    return run('release', async () => {
      const result = await evaluate(`(async () => {
        if (location.origin !== ${originJS}) return {skipped:'origin-changed'};
        const probe = window[${keyJS}];
        if (probe) { for (const type of probe.types || ['mousemove']) document.removeEventListener(type,probe.listener,true); delete window[${keyJS}]; }
        const element = document.querySelector(${selectorJS});
        if (${ownsLock} && element && document.pointerLockElement === element) { ${exitLockJS} }
        return {released:!element || document.pointerLockElement !== element};
      })()`, {awaitPromise:true});
      if (result.released === false) throw new Error('Pointer lock release not confirmed');
      ownsLock = false;
      position = null;
      reportedClient = null;
      lastSeq = null;
      lockEpoch = null;
      state = 'unprepared';
      return {state,...result};
    });
  }

  return {arm,prepare,planTurn,turn,release,
    getState:() => ({state,busy,ownsLock,position:position ? {...position} : null,
      viewport:[width,height],availableDisplacement:displacementBudget(),...coordinateContract,
      observationBasis:'Last verified position only; this accessor does not observe the browser'}),
    getTrace:() => structuredClone(trace)};
}
