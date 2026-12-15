import test from 'node:test';
import assert from 'node:assert/strict';
import { submitPetShot } from '../scripts/interstellar-pet-shot.mjs';

function fixture(overrides = {}, failStage) {
  const events = [];
  let stage;
  const options = {
    from: [100, 180], to: [80, 240], viewport: [600, 500],
    gameRect: { x: 0, y: 100, width: 600, height: 350 },
    holdMs: 1, holdCalibration: 'mock calibration only, not live',
    observedReturnedAt: Date.now(), maxObservationAgeMs: 10000,
    cdp: { async send(method, params) {
      assert.equal(method, 'Input.dispatchMouseEvent');
      stage = params.type === 'mousePressed' ? 'press'
        : params.type === 'mouseReleased' ? 'release'
          : params.buttons ? 'heldMove' : 'moveToSource';
      events.push(stage);
      if (stage === failStage) throw new Error(`mock ${stage} failure`);
    } },
    tab: { async getAXState() { events.push('ax'); if (failStage === 'ax') throw new Error('mock ax failure'); return { ok: true }; } },
    capture: async () => { events.push('capture'); if (failStage === 'capture') throw new Error('mock capture failure'); return { evidence: 'mock only' }; },
    ...overrides,
  };
  return { options, events };
}

test('one shot releases before AX/capture, records invocation and hold timing', async () => {
  const { options, events } = fixture();
  const trace = await submitPetShot(options);
  assert.deepEqual(events, ['moveToSource', 'press', 'heldMove', 'release', 'ax', 'capture']);
  assert.equal(trace.status, 'returned');
  assert.equal(trace.releaseReturned, true);
  assert.equal(trace.plannedHoldMs, 1);
  assert.ok(trace.actualHoldWaitMs >= 0);
  assert.ok(trace.pressInvokedToReleaseReturnedMs >= trace.actualHoldWaitMs);
  assert.ok(trace.observationToSubmissionMs >= 0);
  assert.ok(trace.releaseReturnedAt);
  for (const call of trace.calls) {
    assert.ok(call.startedAt && call.returnedAt && call.settledAt);
    assert.ok(call.elapsedMs >= 0);
  }
});

const rejectionCases = [
  ['stale observation', () => ({ observedReturnedAt: Date.now() - 100000 })],
  ['future observation', () => ({ observedReturnedAt: Date.now() + 100000 })],
  ['outside game', () => ({ to: [80, 80] })],
  ['on excluded right edge', () => ({ from: [600, 180] })],
  ['game outside viewport', () => ({ gameRect: { x: 0, y: 100, width: 601, height: 350 } })],
  ['zero viewport', () => ({ viewport: [0, 500] })],
  ['no hold', () => ({ holdMs: undefined })],
  ['too long hold', () => ({ holdMs: 1501 })],
  ['no calibration', () => ({ holdCalibration: '' })],
  ['insufficient deadline', () => ({ deadlineAt: Date.now() + 100, reserveMs: 100, estimatedDispatchMs: 100 })],
  ['deadline without measured budget', () => ({ deadlineAt: Date.now() + 10000, reserveMs: 100 })],
  ['orphan budget', () => ({ reserveMs: 100 })],
];
for (const [name, changes] of rejectionCases) {
  test(`${name}: reject before any input`, async () => {
    const { options, events } = fixture(changes());
    await assert.rejects(submitPetShot(options), error => {
      assert.equal(error.trace.status, 'rejected_before_press');
      assert.equal(error.trace.pressAttempted, false);
      return true;
    });
    assert.deepEqual(events, []);
  });
}

test('time spent moving to source is rechecked before press', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { options, events } = fixture({ deadlineAt: now + 1000, reserveMs: 100, estimatedDispatchMs: 100 });
  const originalSend = options.cdp.send;
  options.cdp.send = async (...args) => { await originalSend(...args); now += 900; };
  await assert.rejects(submitPetShot(options), /Insufficient deadline budget/);
  assert.deepEqual(events, ['moveToSource', 'ax']);
});

test('observation can also expire while first move is pending', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { options, events } = fixture({ maxObservationAgeMs: 100 });
  const originalSend = options.cdp.send;
  options.cdp.send = async (...args) => { await originalSend(...args); now += 200; };
  await assert.rejects(submitPetShot(options), /Observation is stale/);
  assert.deepEqual(events, ['moveToSource', 'ax']);
});

for (const slowStage of ['press', 'heldMove']) {
  test(`slow ${slowStage}: skip hold after held move, release once and record deadline overrun`, async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const timer = t.mock.method(globalThis, 'setTimeout', () => { throw new Error('A hold must not be scheduled'); });
    const { options, events } = fixture({ holdMs: 100, deadlineAt: now + 1000, reserveMs: 100, estimatedDispatchMs: 100 });
    const originalSend = options.cdp.send;
    options.cdp.send = async (method, params) => {
      await originalSend(method, params);
      if ((slowStage === 'press' && params.type === 'mousePressed')
        || (slowStage === 'heldMove' && params.type === 'mouseMoved' && params.buttons === 1)) now += 800;
      if (params.type === 'mouseReleased') now += 250;
    };
    await assert.rejects(submitPetShot(options), error => {
      assert.match(error.message, /Insufficient deadline budget after held move/);
      assert.equal(error.trace.status, 'failed_no_retry');
      assert.equal(error.trace.holdSkippedReason, 'insufficient_deadline_budget_after_held_move');
      assert.equal(error.trace.holdStartedAt, undefined);
      assert.equal(error.trace.actualHoldWaitMs, undefined);
      assert.equal(error.trace.deadlineRemainingAfterHeldMoveMs, 200);
      assert.equal(error.trace.releaseInvokedAfterDeadline, false);
      assert.equal(error.trace.releaseReturnedAfterDeadline, true);
      assert.equal(error.trace.deadlineRemainingAtReleaseReturnedMs, -50);
      return true;
    });
    assert.equal(timer.mock.callCount(), 0);
    assert.deepEqual(events, ['moveToSource', 'press', 'heldMove', 'release', 'ax']);
  });
}

for (const failedStage of ['press', 'heldMove', 'release', 'ax', 'capture']) {
  test(`${failedStage} failure never retries and preserves one cleanup release`, async () => {
    const { options, events } = fixture({}, failedStage);
    await assert.rejects(submitPetShot(options), error => {
      assert.equal(error.trace.status, 'failed_no_retry');
      assert.equal(error.trace.releaseAttempted, true);
      assert.equal(error.trace.releaseReturned, failedStage !== 'release');
      assert.ok(error.trace.errors.some(item => item.message.includes(failedStage)));
      return true;
    });
    assert.equal(events.filter(x => x === 'press').length, 1);
    assert.equal(events.filter(x => x === 'release').length, 1);
    assert.equal(events.filter(x => x === 'ax').length, 1);
    assert.ok(events.indexOf('release') < events.indexOf('ax'));
    if (failedStage !== 'capture') assert.equal(events.includes('capture'), false);
  });
}

test('initial move failure does not press or release, still attempts AX', async () => {
  const { options, events } = fixture({}, 'moveToSource');
  await assert.rejects(submitPetShot(options));
  assert.deepEqual(events, ['moveToSource', 'ax']);
});

test('release and AX errors do not hide the original input failure', async () => {
  const { options, events } = fixture({}, 'heldMove');
  const originalSend = options.cdp.send;
  options.cdp.send = async (method, params) => {
    await originalSend(method, params);
    if (params.type === 'mouseReleased') throw new Error('mock disconnected during release');
  };
  options.tab.getAXState = async () => { events.push('ax'); throw new Error('mock disconnected during AX'); };
  await assert.rejects(submitPetShot(options), error => {
    assert.match(error.message, /heldMove failure/);
    assert.deepEqual(error.trace.errors.map(item => item.stage), ['input', 'release', 'ax']);
    assert.equal(error.trace.releaseReturned, false);
    return true;
  });
  assert.deepEqual(events, ['moveToSource', 'press', 'heldMove', 'release', 'ax']);
});

test('optional capture omitted: no screenshot backend or implicit connection', async () => {
  const { options, events } = fixture({ capture: undefined });
  await submitPetShot(options);
  assert.deepEqual(events, ['moveToSource', 'press', 'heldMove', 'release', 'ax']);
});
