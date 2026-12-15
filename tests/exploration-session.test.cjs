'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createSession } = require('../src/exploration-session.cjs');

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'honkai-exploration-session-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'host-frame.png'); await fs.writeFile(source, 'fixture image');
  const statePath = path.join(dir, 'session.json'); let time = Date.parse('2026-10-15T02:00:00Z'), captures = 0;
  const live = { secondaryLaunchId: 'launch-one', epoch: 'epoch-one', viewport: [1200, 800], devicePixelRatio: 1.5, targetVisible: true, hasLock: false };
  const calls = [], actions = [];
  let captureFailure = false;
  const request = async (route, input) => {
    calls.push({ route, input });
    if (route === '/status') return { secondaryLaunchId: live.secondaryLaunchId, epoch: live.epoch, active: null };
    const diagnostics = { origin: 'https://sr.mihoyo.com', viewport: live.viewport, devicePixelRatio: live.devicePixelRatio,
      focus: true, visibility: 'visible', targetVisible: live.targetVisible, cloudInterrupted: false, hasLock: live.hasLock };
    if (input.operation === 'diagnostics') return { ok: true, diagnostics };
    if (input.operation === 'capture') {
      if (captureFailure) throw Error('MOCK_CAPTURE_FAILED');
      await fs.writeFile(source, `frame-${++captures}`); return { ok: true, frame: { screenshot: source }, diagnostics };
    }
    actions.push(input);
    if (input.action === 'cloud_exit') return { verified: true, screenshot: source, freeMinutes: 100, coinMinutes: 0 };
    return { ok: true, diagnostics, control: { released: true } };
  };
  const restart = () => createSession({ statePath, request, now: () => time });
  let session = restart();
  await session.run({ op: 'init', confirmed: true, accountLabel: 'test account', layoutEvidence: [source] });
  async function captureReview(extra = {}) {
    const { frame } = await session.run({ op: 'capture' });
    await session.run({ op: 'review', frameId: frame.frameId, scene: 'world', stable: true, progress: 'observed', notes: 'visible safe test landmark', anchor: 'start', floor: '1F', space: 'world', ...extra });
    return frame;
  }
  const budget = { maxAttempts: 3, maxElapsedMs: 600000, maxFrameAgeMs: 120000 };
  await session.run({ op: 'point', pointId: 'C1', budget });
  let frame = await captureReview();
  await session.run({ op: 'calibrate', frameId: frame.frameId, notes: 'short movement and both camera directions independently reviewed' });
  const segment = { id: 'corridor', hypothesisId: 'entry-A', from: 'start', to: 'corner', floor: '1F', space: 'world', kind: 'walk',
    entryLandmarks: ['visible doorway'], evidence: [source], expectedExit: 'corner', returnAnchor: 'start', status: 'candidate' };
  await session.run({ op: 'route', segment });
  const step = frameId => ({ op: 'step', frameId, expectedChange: 'character approaches visible corner', purpose: 'navigation', action: { type: 'key', key: 'w', holdMs: 200 } });
  return { dir, source, live, calls, actions, budget, segment, step, captureReview, frame,
    run: command => session.run(command), restart: () => { session = restart(); },
    advance: ms => { time += ms; }, failCapture: () => { captureFailure = true; }, recoverCapture: () => { captureFailure = false; },
    state: () => fs.readFile(statePath, 'utf8').then(JSON.parse) };
}

test('one finite action returns a new receipt; unreviewed or no-progress first segment cannot send a second', async t => {
  const f = await fixture(t), first = await f.run(f.step(f.frame.frameId));
  assert.equal(first.status, 'review_required'); assert.notEqual(first.frame.frameId, f.frame.frameId);
  assert.equal(f.actions.filter(x => x.operation === 'key').length, 1);
  await assert.rejects(f.run(f.step(first.frame.frameId)), /LATEST_FRAME_REVIEW_REQUIRED/);
  await f.run({ op: 'review', frameId: first.frame.frameId, scene: 'world', stable: true, progress: 'no_progress', notes: 'same character position against collision wall', anchor: 'start', floor: '1F', space: 'world' });
  await assert.rejects(f.run(f.step(first.frame.frameId)), /OBSERVED_PROGRESS_REQUIRED/);
  const fresh = await f.captureReview();
  const blocked = await f.run(f.step(fresh.frameId));
  assert.equal(blocked.blocked.decision, 'change_hypothesis'); assert.equal(blocked.inputSent, false);
  assert.equal(f.actions.filter(x => x.operation === 'key').length, 1);
});

test('failure history and immutable budgets survive process restart; renamed hypothesis requires changed condition', async t => {
  const f = await fixture(t), first = await f.run(f.step(f.frame.frameId));
  await f.run({ op: 'review', frameId: first.frame.frameId, scene: 'world', stable: true, progress: 'no_progress', notes: 'wall', anchor: 'start', floor: '1F', space: 'world' });
  f.restart();
  await assert.rejects(f.run({ op: 'point', pointId: 'C1', budget: { ...f.budget, maxAttempts: 99 } }), /IMMUTABLE/);
  const frame = await f.captureReview();
  await f.run({ op: 'route', segment: { ...f.segment, hypothesisId: 'renamed' } });
  const blocked = await f.run(f.step(frame.frameId));
  assert.equal(blocked.blocked.reasons[0], 'renaming_hypothesis_is_not_new_evidence');
  assert.equal((await f.state()).points.C1.attempts.length, 1);
  f.advance(600001); f.restart();
  const current = await f.captureReview();
  await assert.rejects(f.run(f.step(current.frameId)), /POINT_BUDGET_EXHAUSTED/);
});

test('successes are recorded but do not exhaust the failure retry budget', async t => {
  const f = await fixture(t);
  await f.run({ op: 'point', pointId: 'normal-route', budget: { ...f.budget, maxAttempts: 1 } });
  await f.run({ op: 'route', segment: f.segment });
  let frame = f.frame;
  for (let n = 0; n < 4; n++) {
    const result = await f.run(f.step(frame.frameId)); assert.equal(result.inputSent, true); frame = result.frame;
    await f.run({ op: 'review', frameId: frame.frameId, scene: 'world', stable: true, progress: 'observed', notes: 'landmark distance reduced', anchor: 'start', floor: '1F', space: 'world' });
  }
  const state = await f.state(); assert.equal(state.points['normal-route'].attempts.length, 4);
});

test('long WASD requires a verified ready route and sends exactly one bounded host action', async t => {
  const f = await fixture(t), longStep = { ...f.step(f.frame.frameId), action: { type: 'key', key: 'w', holdMs: 3000 } };
  await assert.rejects(f.run(longStep), /LONG_MOVEMENT_REQUIRES_VERIFIED_ROUTE/);
  assert.equal(f.actions.length, 0); assert.equal((await f.state()).points.C1.attempts.length, 0);
  await f.run({ op: 'route', segment: { ...f.segment, status: 'verified', from: 'other-anchor' } });
  assert.equal((await f.run(longStep)).blocked.decision, 'relocalize'); assert.equal(f.actions.length, 0);
  await f.run({ op: 'route', segment: { ...f.segment, status: 'verified' } });
  await assert.rejects(f.run({ ...longStep, action: { type: 'key', key: 'w', holdMs: 3001 } }), /FINITE_KEY_DURATION_REQUIRED/);
  for (const key of ['m', 'Escape', '1', '2', '3', '4', 'f']) {
    await assert.rejects(f.run({ ...longStep, purpose: key === 'f' ? 'chest_interaction' : 'menu_navigation', action: { type: 'key', key, holdMs: 1001 } }), /FINITE_KEY_DURATION_REQUIRED/);
  }
  const result = await f.run(longStep);
  assert.equal(result.status, 'review_required'); assert.equal(f.actions.length, 1);
  assert.equal(f.actions[0].operation, 'key'); assert.equal(f.actions[0].key, 'w'); assert.equal(f.actions[0].holdMs, 3000);
  assert.equal((await f.state()).points.C1.attempts[0].decision.decision, 'ready_for_segment');
  await assert.rejects(f.run({ ...longStep, frameId: result.frame.frameId }), /LATEST_FRAME_REVIEW_REQUIRED/);
  assert.equal(f.actions.length, 1);
});

test('changed host and viewport invalidate old commands without sending input', async t => {
  const f = await fixture(t); f.live.viewport = [1198, 798];
  await assert.rejects(f.run(f.step(f.frame.frameId)), /VIEWPORT_CHANGED_REBIND_REQUIRED/); assert.equal(f.actions.length, 0);
  let state = await f.state(); assert.equal(state.calibration, null); assert.equal(state.route, null); assert.equal(state.frame, null);
  await f.run({ op: 'rebind', confirmed: true, accountLabel: 'test account', layoutEvidence: [f.source] });
  const frame = await f.captureReview();
  f.live.epoch = 'epoch-two';
  await assert.rejects(f.run({ ...f.step(frame.frameId), action: { type: 'key', key: 'm' } }), /HOST_CHANGED_REBIND_REQUIRED/);
  assert.equal(f.actions.length, 0);
});

test('release and verified cloud exit remain available with pending review and changed viewport', async t => {
  const f = await fixture(t); await f.run(f.step(f.frame.frameId)); f.live.viewport = [1198, 798];
  const released = await f.run({ op: 'release' }); assert.equal(released.ok, true);
  const exit = await f.run({ op: 'exit' }); assert.equal(exit.ok, true); assert.equal(exit.exit.verified, true);
  assert.equal(f.actions.filter(x => x.action === 'cloud_exit').length, 1);
  const state = await f.state(); assert.equal(state.pendingAttemptId, null); assert.equal(state.points.C1.attempts[0].outcome, 'unknown');
  assert.equal(state.points.C1.attempts[0].status, 'stopped_by_exit');
});

test('input outcome remains pending on capture failure; the pre-action frame cannot authorize review or retry', async t => {
  const f = await fixture(t); f.failCapture();
  await assert.rejects(f.run(f.step(f.frame.frameId)), /MOCK_CAPTURE_FAILED/); f.restart();
  await assert.rejects(f.run({ op: 'review', frameId: f.frame.frameId, scene: 'world', stable: true, progress: 'observed', notes: 'invalid old image' }), /POST_ACTION_FRAME_REQUIRED/);
  assert.ok((await f.state()).pendingAttemptId); assert.equal(f.actions.length, 1);
  const exit = await f.run({ op: 'exit' }); assert.equal(exit.ok, true);
});

test('menu actions invalidate direction; a new world observation needs recalibration', async t => {
  const f = await fixture(t), result = await f.run({ ...f.step(f.frame.frameId), purpose: 'menu_navigation', action: { type: 'key', key: 'm' }, expectedChange: 'open map' });
  const state = await f.state(); assert.equal(state.calibration, null); assert.equal(state.route, null);
  await f.run({ op: 'review', frameId: result.frame.frameId, scene: 'map', stable: true, progress: 'observed', notes: 'map is visibly open' });
  const drag = await f.run({ op: 'step', frameId: result.frame.frameId, purpose: 'menu_navigation', expectedChange: 'map pans', action: { type: 'drag', from: { x: 200, y: 200 }, to: { x: 400, y: 200 } } });
  assert.equal(drag.status, 'review_required'); assert.equal(f.actions.at(-1).steps.length, 1); assert.equal(f.actions.at(-1).steps[0].type, 'drag');
});

test('cloud homepage can be captured and enter_cloud is review-gated without a visible game target', async t => {
  const f = await fixture(t); f.live.targetVisible = false;
  const frame = await f.captureReview({ scene: 'home', anchor: null, floor: null, space: null, notes: 'cloud homepage enter button visible' });
  const result = await f.run({ op: 'loginAction', frameId: frame.frameId, loginAction: 'enter_cloud', expectedChange: 'cloud session loading' });
  assert.equal(result.status, 'review_required'); assert.equal(f.actions.at(-1).action, 'login_action');
  assert.equal(f.actions.at(-1).loginAction, 'enter_cloud');
});

test('unsafe key, broad batches and unreviewed wheel actions are rejected before input', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run({ ...f.step(f.frame.frameId), action: { type: 'key', key: 'Enter' } }), /KEY_NOT_ALLOWED/);
  await assert.rejects(f.run({ ...f.step(f.frame.frameId), action: { type: 'batch', steps: [] } }), /ACTION_NOT_ALLOWED/);
  await assert.rejects(f.run({ ...f.step(f.frame.frameId), action: { type: 'wheel', x: 100, y: 100, deltaY: 300 } }), /MAP_OR_MENU_REQUIRED/);
  assert.equal(f.actions.length, 0);
});

test('locked menu/map/home/world coordinate actions are rejected before attempt or input and need a new frame', async t => {
  const actions = [{ type: 'click', x: 100, y: 100 }, { type: 'wheel', x: 100, y: 100, deltaY: 300 },
    { type: 'drag', from: { x: 200, y: 200 }, to: { x: 400, y: 200 } }];
  for (const scene of ['menu', 'map', 'home', 'world']) {
    for (const action of actions.filter(action => ['menu', 'map'].includes(scene) || action.type === 'click')) {
      const f = await fixture(t); f.live.hasLock = true;
      if (scene === 'home') f.live.targetVisible = false;
      const frame = await f.captureReview({ scene });
      const command = { op: 'step', frameId: frame.frameId, purpose: scene === 'home' ? 'login' : scene === 'world' ? 'chest_interaction' : 'menu_navigation', expectedChange: 'reviewed coordinate target responds', action };
      await assert.rejects(f.run(command), /POINTER_LOCK_BLOCKS_COORDINATE_ACTION_USE_NORMAL_MENU_THEN_CAPTURE_REVIEW/);
      const state = await f.state();
      assert.equal(f.actions.length, 0); assert.equal(state.points.C1.attempts.length, 0); assert.equal(state.pendingAttemptId, null);
      assert.equal(state.frame, null); assert.equal(state.review, null); assert.equal(state.calibration, null);
      assert.equal(state.events.at(-1).type, 'coordinate_action_blocked'); assert.equal(state.events.at(-1).inputSent, false);
      f.live.hasLock = false;
      await assert.rejects(f.run(command), /LATEST_FRAME_REVIEW_REQUIRED/);
      const fresh = await f.captureReview({ scene }); const result = await f.run({ ...command, frameId: fresh.frameId });
      assert.equal(result.status, 'review_required'); assert.equal(f.actions.length, 1); assert.equal(f.actions[0].steps[0].type, action.type);
    }
  }
});

test('unknown Pointer Lock state fails closed for coordinates without blocking reviewed recovery keys or scoped turns', async t => {
  const f = await fixture(t); f.live.hasLock = undefined;
  await assert.rejects(f.run({ ...f.step(f.frame.frameId), purpose: 'menu_navigation', action: { type: 'click', x: 100, y: 100 } }), /POINTER_LOCK_STATE_UNKNOWN_CAPTURE_REVIEW_REQUIRED/);
  assert.equal(f.actions.length, 0); assert.equal((await f.state()).points.C1.attempts.length, 0);
  f.live.hasLock = true;
  const frame = await f.captureReview({ scene: 'menu' });
  const key = await f.run({ op: 'step', frameId: frame.frameId, purpose: 'menu_navigation', expectedChange: 'normal menu closes', action: { type: 'key', key: 'Escape', holdMs: 80 } });
  assert.equal(key.status, 'review_required'); assert.equal(f.actions.at(-1).operation, 'key');
  await f.run({ op: 'review', frameId: key.frame.frameId, scene: 'world', stable: true, progress: 'observed', notes: 'world visible after normal menu recovery' });
  const turn = await f.run({ op: 'step', frameId: key.frame.frameId, purpose: 'control_calibration', expectedChange: 'finite guarded camera change', action: { type: 'turn', dx: 40, steps: 2 } });
  assert.equal(turn.status, 'review_required'); assert.equal(f.actions.at(-1).operation, 'turnScoped');
});

test('explicit abandon preserves an unknown attempt and permits another point without pretending progress', async t => {
  const f = await fixture(t), first = await f.run(f.step(f.frame.frameId));
  await f.run({ op: 'review', frameId: first.frame.frameId, scene: 'world', stable: true, progress: 'unknown', notes: 'cloud frame does not establish route outcome', anchor: 'start', floor: '1F', space: 'world' });
  await assert.rejects(f.run({ op: 'point', pointId: 'C2', budget: f.budget }), /PENDING_ACTION_REVIEW_REQUIRED/);
  const skipped = await f.run({ op: 'abandon', frameId: first.frame.frameId, reason: 'uncertain entrance; move to prepared C2' });
  assert.equal(skipped.outcome, 'unconfirmed'); f.restart();
  await f.run({ op: 'point', pointId: 'C2', budget: f.budget });
  const state = await f.state(), attempt = state.points.C1.attempts[0];
  assert.equal(attempt.outcome, 'unknown'); assert.equal(attempt.status, 'abandoned_by_review');
  assert.equal(state.pendingAttemptId, null); assert.equal(state.calibration, null);
  assert.equal(f.actions.length, 1);
});

test('failure retry budget survives reselecting the point and restarting', async t => {
  const f = await fixture(t); await f.run({ op: 'point', pointId: 'one-failure', budget: { ...f.budget, maxAttempts: 1 } });
  await f.run({ op: 'route', segment: f.segment });
  const result = await f.run(f.step(f.frame.frameId));
  await f.run({ op: 'review', frameId: result.frame.frameId, scene: 'world', stable: true, progress: 'no_progress', notes: 'blocked doorway', anchor: 'start', floor: '1F', space: 'world' });
  f.restart(); await f.run({ op: 'point', pointId: 'one-failure' }); const current = await f.captureReview();
  await f.run({ op: 'route', segment: { ...f.segment, hypothesisId: 'new-entry', changedCondition: 'new doorway visible', evidence: [current.file] } });
  await assert.rejects(f.run(f.step(current.frameId)), /POINT_BUDGET_EXHAUSTED/);
  assert.equal(f.actions.length, 1);
});

test('a reviewed CLI turn submits one host-scoped request and still requires its new image review', async t => {
  const f = await fixture(t);
  const result = await f.run({ op: 'step', frameId: f.frame.frameId, purpose: 'control_calibration', expectedChange: 'landmark shifts to the right after a finite left turn', action: { type: 'turn', dx: -100, steps: 5 } });
  assert.equal(f.actions.length, 1); assert.equal(f.actions[0].operation, 'turnScoped');
  assert.equal(f.actions.some(input => input.operation === 'prepare' || input.operation === 'turn'), false);
  assert.equal(result.status, 'review_required');
  await assert.rejects(f.run(f.step(result.frame.frameId)), /LATEST_FRAME_REVIEW_REQUIRED/);
  assert.equal((await f.state()).calibration, null);
});

async function advanceProgress(t) {
  const f = await fixture(t), action = await f.run(f.step(f.frame.frameId));
  await f.run({ op: 'review', frameId: action.frame.frameId, scene: 'world', stable: true, progress: 'observed',
    notes: 'reached the correct platform; visible chest beside bench and plant', anchor: 'start', floor: '1F', space: 'world' });
  f.advance(620000);
  const frame = await f.captureReview({ notes: 'new current world image confirms visible chest and correct platform' });
  const budgetReview = { op: 'budgetReview', frameId: frame.frameId, remainingMs: 300000, evidenceBasis: 'visible_target',
    notes: 'chest now visible beside the matched bench and plant; recent steps made progress', delayCost: 'menu recovery and image review consumed wall time' };
  return { ...f, frame, budgetReview };
}

test('explicit fresh-world budget review resumes a progressing point without rewriting original budget, history or start', async t => {
  const f = await advanceProgress(t), before = await f.state();
  await assert.rejects(f.run(f.step(f.frame.frameId)), /POINT_BUDGET_EXHAUSTED/);
  const result = await f.run(f.budgetReview); assert.equal(result.ok, true); assert.equal(result.inputSent, false);
  const reviewed = await f.state(), p = reviewed.points.C1;
  assert.equal(p.startedAt, before.points.C1.startedAt); assert.deepEqual(p.budget, before.points.C1.budget);
  assert.deepEqual(p.originalBudget, before.points.C1.budget); assert.deepEqual(p.attempts, before.points.C1.attempts);
  assert.equal(p.budgetReviews.length, 1); assert.equal(p.budgetReviews[0].elapsedWallMs, 620000);
  assert.equal(p.budgetReviews[0].elapsedBeyondPreviousDeadlineMs, 20000);
  assert.equal(p.budgetReviews[0].requestedRemainingMs, 300000); assert.equal(result.effectiveBudget.maxElapsedMs, 920000);
  assert.equal(p.budgetReviews[0].failedOrUnknownAttemptsAtReview, 0);
  assert.equal(f.actions.length, 1);
  f.restart(); const next = await f.run(f.step(f.frame.frameId)); assert.equal(next.inputSent, true);
  assert.equal((await f.state()).points.C1.attempts.length, 2);
});

test('budget review remains single-use across restart, and its new deadline still stops further movement', async t => {
  const f = await advanceProgress(t); await f.run(f.budgetReview); const audit = structuredClone((await f.state()).points.C1.budgetReviews[0]);
  f.restart(); await assert.rejects(f.run(f.budgetReview), /POINT_BUDGET_REVIEW_ALREADY_USED/);
  await f.run({ op: 'point', pointId: 'C1', budget: f.budget });
  f.advance(300001); const frame = await f.captureReview();
  await f.run({ op: 'route', segment: f.segment });
  await assert.rejects(f.run(f.step(frame.frameId)), /POINT_BUDGET_EXHAUSTED/);
  assert.deepEqual((await f.state()).points.C1.budgetReviews, [audit]);
});

test('budget review rejects an old frame, menu evidence, changed host or viewport without loosening any guard', async t => {
  for (const mode of ['old-frame', 'stale', 'menu', 'host', 'viewport']) {
    const f = await advanceProgress(t); let command = { ...f.budgetReview };
    if (mode === 'old-frame') { await f.captureReview(); }
    if (mode === 'stale') f.advance(f.budget.maxFrameAgeMs + 1);
    if (mode === 'menu') { const frame = await f.captureReview({ scene: 'menu' }); command.frameId = frame.frameId; }
    if (mode === 'host') f.live.epoch = 'changed';
    if (mode === 'viewport') f.live.viewport = [1198, 798];
    await assert.rejects(f.run(command));
    assert.equal((await f.state()).points.C1.budgetReviews.length, 0); assert.equal(f.actions.length, 1);
  }
});

test('budget review cannot increase failed-attempt limits, frame age limits or the ten-minute renewal cap', async t => {
  const f = await advanceProgress(t);
  for (const edit of [{ maxAttempts: 99 }, { maxFrameAgeMs: 999999 }, { remainingMs: 600001 }, { remainingMs: 0 }, { notes: '' }, { delayCost: '' }, { evidenceBasis: 'elapsed_time_only' }]) {
    await assert.rejects(f.run({ ...f.budgetReview, ...edit }));
  }
  const state = await f.state(); assert.deepEqual(state.points.C1.budget, f.budget); assert.equal(state.points.C1.budgetReviews.length, 0);
  assert.equal(f.actions.length, 1);
});

test('a failed or unknown latest action cannot earn extra time even after another fresh world capture', async t => {
  for (const progress of ['no_progress', 'unknown']) {
    const f = await fixture(t), result = await f.run(f.step(f.frame.frameId));
    await f.run({ op: 'review', frameId: result.frame.frameId, scene: 'world', stable: true, progress, notes: 'movement result not confirmed', anchor: 'start', floor: '1F', space: 'world' });
    f.advance(620000);
    let frame = result.frame;
    if (progress === 'no_progress') frame = await f.captureReview();
    await assert.rejects(f.run({ op: 'budgetReview', frameId: frame.frameId, remainingMs: 300000, evidenceBasis: 'visible_target', notes: 'candidate nearby', delayCost: 'elapsed observation' }));
    assert.equal((await f.state()).points.C1.budgetReviews.length, 0);
  }
});
