// Import only inside the documented CUA runtime. The caller supplies its already
// verified tab/CDP handles and coordinates from a fresh, stable game observation.
// This module creates no connection and contains no retry or gameplay loop.

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const iso = ms => new Date(ms).toISOString();

function finite(value, name, minimum = 0) {
  if (!Number.isFinite(value) || value < minimum) throw new Error(`${name} must be finite and >= ${minimum}`);
}

function validate(options) {
  const { tab, cdp, from, to, viewport, gameRect, holdMs, holdCalibration,
    observedReturnedAt, maxObservationAgeMs, deadlineAt, reserveMs, estimatedDispatchMs, capture } = options;
  if (!tab || typeof tab.getAXState !== 'function') throw new Error('Caller-verified CUA tab required');
  if (!cdp || typeof cdp.send !== 'function') throw new Error('That tab\'s documented CDP handle required');
  if (!Array.isArray(viewport) || viewport.length !== 2 || !viewport.every(v => Number.isFinite(v) && v > 0)) {
    throw new Error('Current viewport must be [width, height] in CSS pixels');
  }
  if (!gameRect || !['x', 'y', 'width', 'height'].every(k => Number.isFinite(gameRect[k]))
    || gameRect.x < 0 || gameRect.y < 0 || gameRect.width <= 0 || gameRect.height <= 0
    || gameRect.x + gameRect.width > viewport[0] || gameRect.y + gameRect.height > viewport[1]) {
    throw new Error('Current gameRect must fit inside viewport');
  }
  for (const [name, point] of [['from', from], ['to', to]]) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)
      || point[0] < gameRect.x || point[0] >= gameRect.x + gameRect.width
      || point[1] < gameRect.y || point[1] >= gameRect.y + gameRect.height) {
      throw new Error(`${name} must be inside the observed game rectangle`);
    }
  }
  if (from[0] === to[0] && from[1] === to[1]) throw new Error('A shot requires distinct from/to points');
  if (!Number.isInteger(holdMs) || holdMs < 1 || holdMs > 1500) throw new Error('holdMs must be an explicit integer in 1..1500');
  if (typeof holdCalibration !== 'string' || !holdCalibration.trim()) throw new Error('holdCalibration evidence label required');
  finite(observedReturnedAt, 'observedReturnedAt (epoch milliseconds)', 1);
  finite(maxObservationAgeMs, 'maxObservationAgeMs', 1);
  if (deadlineAt !== undefined) {
    finite(deadlineAt, 'deadlineAt (epoch milliseconds)', 1);
    finite(reserveMs, 'reserveMs');
    finite(estimatedDispatchMs, 'estimatedDispatchMs', 1);
  } else if (reserveMs !== undefined || estimatedDispatchMs !== undefined) {
    throw new Error('reserveMs/estimatedDispatchMs require deadlineAt');
  }
  if (capture !== undefined && typeof capture !== 'function') throw new Error('capture must be a caller-supplied function');
}

function checkFreshnessAndBudget(options, now) {
  const age = now - options.observedReturnedAt;
  if (age < 0) throw new Error('Observation timestamp is in the future; check the clock basis');
  if (age > options.maxObservationAgeMs) throw new Error('Observation is stale; obtain and inspect a new frame');
  if (options.deadlineAt !== undefined
    && options.deadlineAt - now < options.holdMs + options.estimatedDispatchMs + options.reserveMs) {
    throw new Error('Insufficient deadline budget before press');
  }
}

/**
 * Submit exactly one caller-decided shot. All timestamps use the same host clock
 * as observedReturnedAt/deadlineAt. Input return does not prove game acceptance.
 * Throws on validation or execution failure; error.trace preserves diagnostics.
 */
export async function submitPetShot(options) {
  const trace = {
    schemaVersion: 1, startedAt: iso(Date.now()), status: 'validating',
    evidenceLimit: 'CUA/CDP invocation and return only; no server receipt, game effect, or hard real-time guarantee',
    calls: [], errors: [], pressAttempted: false, releaseAttempted: false, releaseReturned: false,
  };
  const start = performance.now();
  let failure;
  let inputAttempted = false;
  let releasePoint;
  let pressedAt;
  let pressReturnedAt;
  let releaseInvokedAt;

  const rememberFailure = (stage, error) => {
    trace.errors.push({ stage, message: String(error?.message || error) });
    if (!failure) failure = error instanceof Error ? error : new Error(String(error));
  };
  const timed = async (stage, invoke, params) => {
    const call = { stage, startedAt: iso(Date.now()), status: 'pending', ...(params ? { params } : {}) };
    const callStart = performance.now();
    trace.calls.push(call);
    try {
      const result = await invoke();
      call.returnedAt = iso(Date.now());
      call.status = 'returned';
      return result;
    } catch (error) {
      call.status = 'failed';
      call.error = String(error?.message || error);
      throw error;
    } finally {
      call.settledAt = iso(Date.now());
      call.elapsedMs = performance.now() - callStart;
    }
  };

  try {
    validate(options);
    checkFreshnessAndBudget(options, Date.now());
    const { cdp } = options;
    const from = [...options.from];
    const to = [...options.to];
    trace.observedReturnedAt = iso(options.observedReturnedAt);
    trace.maxObservationAgeMs = options.maxObservationAgeMs;
    trace.viewport = [...options.viewport];
    trace.gameRect = { ...options.gameRect };
    trace.from = [...from];
    trace.to = [...to];
    trace.holdCalibration = options.holdCalibration;
    trace.plannedHoldMs = options.holdMs;
    if (options.deadlineAt !== undefined) {
      trace.deadlineAt = iso(options.deadlineAt);
      trace.reserveMs = options.reserveMs;
      trace.estimatedDispatchMs = options.estimatedDispatchMs;
    }
    const submittedAt = Date.now();
    trace.submittedAt = iso(submittedAt);
    trace.observationToSubmissionMs = submittedAt - options.observedReturnedAt;
    trace.status = 'submitting';
    releasePoint = [...from];
    const dispatch = (stage, params) => {
      inputAttempted = true;
      return timed(stage, () => cdp.send('Input.dispatchMouseEvent', params), params);
    };
    try {
      await dispatch('moveToSource', { type: 'mouseMoved', x: from[0], y: from[1], button: 'none', buttons: 0 });
      // A slow initial CDP call can consume the budget. Refuse the press then.
      checkFreshnessAndBudget(options, Date.now());
      trace.pressAttempted = true;
      pressedAt = performance.now();
      await dispatch('press', { type: 'mousePressed', x: from[0], y: from[1], button: 'left', buttons: 1, clickCount: 1 });
      pressReturnedAt = performance.now();
      releasePoint = [...to];
      await dispatch('heldMove', { type: 'mouseMoved', x: to[0], y: to[1], button: 'left', buttons: 1 });
      if (options.deadlineAt !== undefined) {
        const checkedAt = Date.now();
        trace.deadlineCheckAfterHeldMoveAt = iso(checkedAt);
        trace.deadlineRemainingAfterHeldMoveMs = options.deadlineAt - checkedAt;
        // Reuse the full dispatch estimate as a conservative release allowance.
        // Pending CDP calls cannot be cancelled; this only avoids adding a hold
        // after the last call has returned with too little budget remaining.
        if (trace.deadlineRemainingAfterHeldMoveMs < options.holdMs + options.estimatedDispatchMs + options.reserveMs) {
          trace.holdSkippedReason = 'insufficient_deadline_budget_after_held_move';
          throw new Error('Insufficient deadline budget after held move; releasing immediately');
        }
      }
      trace.holdStartedAt = iso(Date.now());
      const holdStarted = performance.now();
      await sleep(options.holdMs);
      trace.holdReturnedAt = iso(Date.now());
      trace.actualHoldWaitMs = performance.now() - holdStarted;
    } catch (error) {
      rememberFailure('input', error);
    } finally {
      // A rejected press could still have reached the remote endpoint. Always
      // attempt release once after ANY press attempt, never replay the shot.
      if (trace.pressAttempted) {
        trace.releaseAttempted = true;
        releaseInvokedAt = performance.now();
        const releaseInvokedWallTime = Date.now();
        trace.releaseInvokedAt = iso(releaseInvokedWallTime);
        if (options.deadlineAt !== undefined) {
          trace.deadlineRemainingAtReleaseInvokedMs = options.deadlineAt - releaseInvokedWallTime;
          trace.releaseInvokedAfterDeadline = releaseInvokedWallTime > options.deadlineAt;
        }
        trace.pressInvokedToReleaseInvokedMs = releaseInvokedAt - pressedAt;
        if (pressReturnedAt !== undefined) trace.pressReturnedToReleaseInvokedMs = releaseInvokedAt - pressReturnedAt;
        try {
          await dispatch('release', { type: 'mouseReleased', x: releasePoint[0], y: releasePoint[1], button: 'left', buttons: 0, clickCount: 1 });
          trace.releaseReturned = true;
          const releaseReturnedWallTime = Date.now();
          trace.releaseReturnedAt = iso(releaseReturnedWallTime);
          if (options.deadlineAt !== undefined) {
            trace.deadlineRemainingAtReleaseReturnedMs = options.deadlineAt - releaseReturnedWallTime;
            trace.releaseReturnedAfterDeadline = releaseReturnedWallTime > options.deadlineAt;
          }
          trace.pressInvokedToReleaseReturnedMs = performance.now() - pressedAt;
        } catch (error) { rememberFailure('release', error); }
      }
    }
  } catch (error) { rememberFailure('preflight', error); }

  // AX is collected after release, never while waiting for the model to decide
  // what to do with a held mouse. Attempt it after any input, including failures.
  if (inputAttempted) {
    try { await timed('ax', () => options.tab.getAXState()); }
    catch (error) { rememberFailure('ax', error); }
  }
  if (!failure && options.capture) {
    try { trace.captureResult = await timed('capture', () => options.capture()); }
    catch (error) { rememberFailure('capture', error); }
  }
  trace.finishedAt = iso(Date.now());
  trace.elapsedMs = performance.now() - start;
  trace.status = failure ? (trace.pressAttempted ? 'failed_no_retry' : 'rejected_before_press') : 'returned';
  if (failure) {
    failure.trace = trace;
    throw failure;
  }
  return trace;
}
