'use strict';
// A persistent, caller-reviewed exploration loop over the existing sole host.
// No browser connection, image recognition, account inference or automatic retry.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { write: writeJson } = require('./atomic-json.cjs');
const SCENES = new Set(['world', 'map', 'menu', 'dialogue', 'battle', 'puzzle', 'home', 'unknown']);
const PROGRESS = new Set(['observed', 'no_progress', 'unknown']);
const PURPOSES = new Set(['navigation', 'menu_navigation', 'login', 'chest_interaction', 'control_calibration']);
const str = (value, name) => { if (typeof value !== 'string' || !value.trim()) throw Error(name + '_REQUIRED'); return value; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const identity = binding => ({ launchId: binding.launchId, epoch: binding.epoch });
const movement = action => action.type === 'key' && ['w', 'a', 's', 'd'].includes(action.key);

function createTransport(connectionPath) {
  // Pin one command's transport. A registry replacement between diagnostics and
  // a minigame/login request must not silently redirect it to another host.
  let pinnedConnection;
  return async function request(route, body) {
    const connection = pinnedConnection ??= JSON.parse(await fs.readFile(connectionPath, 'utf8'));
    if (!Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535 || typeof connection.token !== 'string') throw Error('INVALID_HOST_REGISTRY');
    const response = await fetch(`http://127.0.0.1:${connection.port}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || `HOST_HTTP_${response.status}`);
    return result;
  };
}

function createSession({ statePath, request, now = () => Date.now() }) {
  const stateFile = path.resolve(statePath), directory = path.dirname(stateFile);
  let state;
  const stamp = () => new Date(now()).toISOString();
  const event = (type, details = {}) => state.events.push({ id: randomUUID(), at: stamp(), type, ...details });
  const save = () => writeJson(stateFile, state);
  function invalidate(reason) {
    state.orientationEpoch = randomUUID(); state.calibration = null; state.route = null;
    event('direction_invalidated', { reason, orientationEpoch: state.orientationEpoch });
  }
  async function evidenceFiles(evidence) {
    if (!Array.isArray(evidence) || !evidence.length) throw Error('EVIDENCE_REQUIRED');
    for (const file of evidence) {
      str(file, 'EVIDENCE_PATH');
      if (!path.isAbsolute(file)) throw Error('ABSOLUTE_EVIDENCE_PATH_REQUIRED');
      if (!(await fs.stat(file)).isFile()) throw Error('EVIDENCE_FILE_REQUIRED');
    }
  }
  async function currentBinding() {
    const status = await request('/status');
    if (status.active) throw Error('ANOTHER_WORKFLOW_ACTIVE');
    if (status.browserMode !== 'headed') throw Error('VISIBLE_BROWSER_REQUIRED');
    str(status.launchId, 'GAME_LAUNCH_ID'); str(status.epoch, 'HOST_EPOCH');
    const result = await request('/task', { action: 'game_control', operation: 'diagnostics', ...identity(status) });
    if (result.ok === false || !result.diagnostics) throw Error(result.error || 'DIAGNOSTICS_FAILED');
    const d = result.diagnostics;
    if (d.origin !== 'https://sr.mihoyo.com' || !Array.isArray(d.viewport) || !d.viewport.every(n => Number.isInteger(n) && n > 0)) throw Error('INVALID_GAME_PAGE');
    return { launchId: status.launchId, epoch: status.epoch, viewport: [...d.viewport], devicePixelRatio: d.devicePixelRatio, diagnostics: d };
  }
  async function verifyBinding({ allowViewportChange = false, input = false, cloudUi = false } = {}) {
    const live = await currentBinding();
    if (live.launchId !== state.session.binding.launchId || live.epoch !== state.session.binding.epoch) {
      state.session.invalidated = 'HOST_CHANGED'; invalidate('host_changed'); state.frame = null; state.review = null;
      await save(); throw Error('HOST_CHANGED_REBIND_REQUIRED');
    }
    if (!same(live.viewport, state.session.binding.viewport) || live.devicePixelRatio !== state.session.binding.devicePixelRatio) {
      state.session.invalidated = 'VIEWPORT_CHANGED'; invalidate('viewport_or_dpi_changed'); state.frame = null; state.review = null;
      await save(); if (!allowViewportChange) throw Error('VIEWPORT_CHANGED_REBIND_REQUIRED');
    }
    if (input && (state.session.invalidated || !live.diagnostics.focus || live.diagnostics.visibility !== 'visible' || !cloudUi && (!live.diagnostics.targetVisible || live.diagnostics.cloudInterrupted))) throw Error('GAME_INPUT_PRECONDITION_FAILED');
    return live;
  }
  async function capture(binding, cause) {
    const startedAt = stamp();
    const result = await request('/task', { action: 'game_control', operation: 'capture', ...identity(binding), expectedViewport: binding.viewport });
    if (result.ok === false || !result.frame?.screenshot) throw Error(result.error || 'CAPTURE_FAILED');
    const bytes = await fs.readFile(result.frame.screenshot), frameId = randomUUID();
    const framesDir = path.join(directory, 'frames'); await fs.mkdir(framesDir, { recursive: true });
    const file = path.join(framesDir, frameId + '.png'); await fs.writeFile(file, bytes, { flag: 'wx' });
    const frame = { frameId, sessionId: state.session.id, binding: identity(binding), viewport: [...binding.viewport],
      capturedAt: startedAt, returnedAt: stamp(), file, sha256: createHash('sha256').update(bytes).digest('hex'),
      captureTimeBasis: 'local host screenshot request start; cloud video frame time unknown', cause,
      observationAuthority: 'unreviewed; caller must inspect this image', pendingAttemptId: state.pendingAttemptId };
    await writeJson(path.join(framesDir, frameId + '.json'), frame);
    state.frame = frame; state.review = null; event('frame_captured', { frameId, cause });
    return frame;
  }
  function point() { const p = state.points[state.pointId]; if (!p) throw Error('POINT_REQUIRED'); return p; }
  function effectiveBudget(p) {
    const review = p.budgetReviews?.at(-1);
    return review ? { ...p.budget, maxElapsedMs: Date.parse(review.deadlineAt) - Date.parse(p.startedAt) } : { ...p.budget };
  }
  function reviewed(frameId) {
    if (!state.frame || frameId !== state.frame.frameId || state.review?.frameId !== frameId) throw Error('LATEST_FRAME_REVIEW_REQUIRED');
    if (!state.review.stable || state.review.scene === 'unknown') throw Error('STABLE_SCENE_REVIEW_REQUIRED');
    const age = now() - Date.parse(state.frame.capturedAt), maxAge = state.points[state.pointId]?.budget.maxFrameAgeMs ?? 120000;
    if (age < 0 || age > maxAge) throw Error('FRAME_REQUEST_AGE_EXCEEDED_CAPTURE_AGAIN');
    if (state.review.progress !== 'observed') throw Error('OBSERVED_PROGRESS_REQUIRED');
    return state.review;
  }
  function findAttempt(id) { return Object.values(state.points).flatMap(p => p.attempts).find(a => a.id === id); }
  function makeInput(action, binding) {
    const base = { action: 'game_control', ...identity(binding), expectedViewport: binding.viewport };
    if (action.type === 'key') {
      if (!['w', 'a', 's', 'd', 'm', 'Escape', '1', '2', '3', '4', 'f'].includes(action.key)) throw Error('KEY_NOT_ALLOWED');
      const holdMs = action.holdMs ?? 120;
      if (!Number.isInteger(holdMs) || holdMs < 50 || holdMs > (movement(action) ? 3000 : 1000)) throw Error('FINITE_KEY_DURATION_REQUIRED');
      if (action.key === 'f') return { action: 'minigame', expectedSize: { width: binding.viewport[0], height: binding.viewport[1] }, steps: [{ type: 'key', key: 'f', holdMs }] };
      return { ...base, operation: 'key', key: action.key, holdMs };
    }
    if (action.type === 'turn') {
      const { dx, dy = 0, steps = 4 } = action;
      if (![dx, dy].every(Number.isInteger) || Math.hypot(dx, dy) === 0 || Math.hypot(dx, dy) > 300 || !Number.isInteger(steps) || steps < 1 || steps > 16) throw Error('INVALID_FINITE_TURN');
      return { ...base, operation: 'turnScoped', dx, dy, steps };
    }
    if (action.type === 'click') {
      if (![action.x, action.y].every(Number.isInteger) || action.x < 0 || action.y < 0 || action.x >= binding.viewport[0] || action.y >= binding.viewport[1]) throw Error('CLICK_OUTSIDE_VIEWPORT');
      if (action.button !== undefined && action.button !== 'left') throw Error('ONLY_REVIEWED_LEFT_CLICK_ALLOWED');
      return { action: 'minigame', expectedSize: { width: binding.viewport[0], height: binding.viewport[1] }, steps: [{ type: 'click', x: action.x, y: action.y, button: 'left' }] };
    }
    if (['wheel', 'drag'].includes(action.type)) {
      const validPoint = point => point && [point.x, point.y].every(Number.isInteger) && point.x >= 0 && point.y >= 0 && point.x < binding.viewport[0] && point.y < binding.viewport[1];
      if (action.type === 'wheel' && (!validPoint(action) || !Number.isInteger(action.deltaY) || Math.abs(action.deltaY) > 1000 || action.deltaY === 0)) throw Error('INVALID_FINITE_WHEEL');
      if (action.type === 'drag' && (!validPoint(action.from) || !validPoint(action.to))) throw Error('INVALID_FINITE_DRAG');
      const step = action.type === 'wheel' ? { type: 'wheel', x: action.x, y: action.y, deltaY: action.deltaY } : { type: 'drag', from: action.from, to: action.to };
      return { action: 'minigame', expectedSize: { width: binding.viewport[0], height: binding.viewport[1] }, steps: [step] };
    }
    if (action.type === 'loginAction') {
      if (!['enter_cloud', 'enter_world', 'switch_compatibility', 'exit_disconnected'].includes(action.loginAction)) throw Error('LOGIN_ACTION_NOT_ALLOWED');
      return { action: 'login_action', loginAction: action.loginAction };
    }
    if (action.type === 'control' && ['arm', 'prepare', 'anchor'].includes(action.operation)) {
      if (action.operation === 'anchor' && (![action.x, action.y].every(Number.isInteger) || action.x < 0 || action.y < 0 || action.x >= binding.viewport[0] || action.y >= binding.viewport[1])) throw Error('INVALID_ANCHOR');
      return { ...base, operation: action.operation, ...(action.operation === 'prepare' ? { activate: action.activate === true } : {}), ...(action.operation === 'anchor' ? { x: action.x, y: action.y } : {}) };
    }
    throw Error('ACTION_NOT_ALLOWED');
  }
  async function execute(command) {
    if (!command || typeof command !== 'object') throw Error('JSON_COMMAND_REQUIRED');
    state = await fs.readFile(stateFile, 'utf8').then(JSON.parse).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (command.op === 'init') {
      if (state) throw Error('SESSION_EXISTS_USE_REBIND_OR_STATUS');
      if (command.confirmed !== true) throw Error('ACCOUNT_AND_LAYOUT_REVIEW_REQUIRED');
      str(command.accountLabel, 'ACCOUNT_LABEL'); await evidenceFiles(command.layoutEvidence);
      const binding = await currentBinding();
      state = { schema_version: 1, session: { id: randomUUID(), createdAt: stamp(), binding, accountLabel: command.accountLabel,
        layoutEvidence: command.layoutEvidence, verificationAuthority: 'caller reviewed account and dedicated visible browser window', invalidated: null },
        orientationEpoch: randomUUID(), calibration: null, route: null, frame: null, review: null, points: {}, pointId: null, pendingAttemptId: null, events: [] };
      event('session_bound'); await save(); return { ok: true, session: state.session, next: 'capture' };
    }
    if (!state || state.schema_version !== 1) throw Error('INITIALIZE_SESSION_FIRST');
    if (command.op === 'status') return { ok: true, state };
    if (command.op === 'rebind') {
      if (command.confirmed !== true) throw Error('ACCOUNT_AND_LAYOUT_REVIEW_REQUIRED');
      str(command.accountLabel, 'ACCOUNT_LABEL'); await evidenceFiles(command.layoutEvidence);
      const binding = await currentBinding();
      if (state.pendingAttemptId && (binding.launchId !== state.session.binding.launchId || binding.epoch !== state.session.binding.epoch)) {
        const pending = findAttempt(state.pendingAttemptId); if (pending) { pending.outcome = 'reset'; pending.status = 'old_host_effect_unverified'; }
        state.pendingAttemptId = null;
      }
      state.session.verificationAuthority = 'caller reviewed account and dedicated visible browser window';
      state.session.binding = binding; state.session.accountLabel = command.accountLabel; state.session.layoutEvidence = command.layoutEvidence;
      state.session.invalidated = null; state.frame = null; state.review = null; invalidate('explicit_rebind');
      event('session_rebound', { binding: identity(binding) }); await save(); return { ok: true, next: 'capture_and_review_then_calibrate', binding };
    }
    if (command.op === 'release' || command.op === 'exit') {
      const binding = await verifyBinding({ allowViewportChange: true });
      let release;
      try { release = await request('/task', { action: 'game_control', operation: 'release', ...identity(binding) }); }
      catch (error) { release = { ok: false, error: error.message }; }
      if (command.op === 'release') { event('released', { result: release }); await save(); return release; }
      const result = await request('/task', { action: 'cloud_exit' });
      if (state.pendingAttemptId) {
        const pending = findAttempt(state.pendingAttemptId);
        if (pending) { pending.outcome = 'unknown'; pending.status = 'stopped_by_exit'; pending.stoppedAt = stamp(); }
        state.pendingAttemptId = null;
      }
      state.session.exit = { at: stamp(), result, release }; invalidate('cloud_exit'); state.review = null;
      event('exit_requested', { ok: result.ok ?? result.verified ?? null }); await save();
      // The helper's explicit homepage result is evidence, not inferred from window closure.
      return { ok: result.ok ?? result.verified ?? false, exit: result, release };
    }
    if (command.op === 'invalidate') {
      str(command.reason, 'INVALIDATION_REASON'); invalidate(command.reason); state.review = null;
      await save(); return { ok: true, next: 'capture_review_calibrate' };
    }
    if (command.op === 'capture') {
      const binding = await verifyBinding(); const frame = await capture(binding, 'explicit_observation'); await save(); return { ok: true, frame, next: 'review' };
    }
    if (command.op === 'review') {
      if (!state.frame || command.frameId !== state.frame.frameId) throw Error('LATEST_FRAME_ID_REQUIRED');
      if (state.pendingAttemptId && state.frame.pendingAttemptId !== state.pendingAttemptId) throw Error('POST_ACTION_FRAME_REQUIRED');
      if (!SCENES.has(command.scene) || !PROGRESS.has(command.progress) || typeof command.stable !== 'boolean') throw Error('EXPLICIT_SCENE_STABILITY_PROGRESS_REQUIRED');
      str(command.notes, 'VISUAL_REVIEW_NOTES');
      if (state.review) throw Error('FRAME_ALREADY_REVIEWED_CAPTURE_NEW_FRAME');
      const priorScene = state.lastReviewedScene;
      if ((priorScene && priorScene !== command.scene) || ['map', 'menu', 'home'].includes(command.scene) || command.orientationChanged === true) invalidate('reviewed_scene_or_orientation_change');
      state.review = { frameId: command.frameId, reviewedAt: stamp(), scene: command.scene, stable: command.stable, progress: command.progress,
        notes: command.notes, anchor: command.anchor ?? null, floor: command.floor ?? null, space: command.space ?? null, authority: 'human/model visual review supplied by caller; not automatic recognition' };
      state.lastReviewedScene = command.scene;
      if (state.pendingAttemptId) {
        const attempt = findAttempt(state.pendingAttemptId); if (!attempt) throw Error('PENDING_ATTEMPT_MISSING');
        if (command.progress === 'observed' && movement(attempt.action) && state.frame.sha256 === attempt.beforeSha256) throw Error('UNCHANGED_IMAGE_CANNOT_CONFIRM_MOVEMENT');
        attempt.outcome = command.progress === 'observed' ? 'progress' : command.progress;
        attempt.evidence = [state.frame.file]; attempt.review = structuredClone(state.review); attempt.reviewedAt = stamp();
        if (command.progress !== 'unknown') state.pendingAttemptId = null;
      }
      event('frame_reviewed', { frameId: command.frameId, progress: command.progress, scene: command.scene }); await save();
      return { ok: true, review: state.review, pendingAttemptId: state.pendingAttemptId };
    }
    if (['abandon', 'skip'].includes(command.op)) {
      point(); str(command.reason, 'ABANDON_REASON');
      if (!state.frame || command.frameId !== state.frame.frameId || state.review?.frameId !== command.frameId) throw Error('LATEST_FRAME_REVIEW_REQUIRED');
      if (state.pendingAttemptId) {
        const attempt = findAttempt(state.pendingAttemptId); if (!attempt) throw Error('PENDING_ATTEMPT_MISSING');
        attempt.outcome = 'unknown'; attempt.status = 'abandoned_by_review'; attempt.abandonedAt = stamp(); attempt.abandonReason = command.reason;
        attempt.evidence = [state.frame.file]; state.pendingAttemptId = null;
      }
      point().lastSkip = { at: stamp(), frameId: command.frameId, reason: command.reason };
      invalidate('point_abandoned'); state.review = null; event('point_skipped', { pointId: state.pointId, reason: command.reason });
      await save(); return { ok: true, pointId: state.pointId, outcome: 'unconfirmed', next: 'select_another_point_then_capture_and_review' };
    }
    if (command.op === 'point') {
      str(command.pointId, 'POINT_ID');
      if (state.pendingAttemptId) throw Error('PENDING_ACTION_REVIEW_REQUIRED');
      if (!state.points[command.pointId]) {
        const b = command.budget;
        if (!b || !['maxAttempts', 'maxElapsedMs', 'maxFrameAgeMs'].every(k => Number.isSafeInteger(b[k]) && b[k] > 0)) throw Error('POSITIVE_INTEGER_POINT_BUDGET_REQUIRED');
        state.points[command.pointId] = { pointId: command.pointId, startedAt: stamp(), budget: structuredClone(b), originalBudget: structuredClone(b), budgetReviews: [], attempts: [] };
      } else if (command.budget && !same(command.budget, state.points[command.pointId].budget)) throw Error('EXISTING_POINT_BUDGET_IS_IMMUTABLE');
      state.pointId = command.pointId; state.route = null; event('point_selected', { pointId: command.pointId }); await save(); return { ok: true, point: point(), effectiveBudget: effectiveBudget(point()) };
    }
    if (command.op === 'budgetReview') {
      const allowed = new Set(['op', 'frameId', 'remainingMs', 'notes', 'evidenceBasis', 'delayCost', 'pointId']);
      if (Object.keys(command).some(key => !allowed.has(key))) throw Error('BUDGET_REVIEW_UNEXPECTED_PARAMETER');
      const p = point();
      if (command.pointId !== undefined && command.pointId !== state.pointId) throw Error('BUDGET_REVIEW_POINT_MISMATCH');
      if (p.budgetReviews?.length) throw Error('POINT_BUDGET_REVIEW_ALREADY_USED');
      if (!Number.isSafeInteger(command.remainingMs) || command.remainingMs < 1 || command.remainingMs > 600000) throw Error('BUDGET_REVIEW_REMAINING_MS_MUST_BE_1_TO_600000');
      str(command.notes, 'NEW_VISIBLE_EVIDENCE_NOTES'); str(command.delayCost, 'ELAPSED_COST_EXPLANATION');
      if (!['visible_target', 'new_landmark'].includes(command.evidenceBasis)) throw Error('VISIBLE_TARGET_OR_NEW_LANDMARK_REQUIRED');
      if (state.pendingAttemptId) throw Error('PENDING_ACTION_REVIEW_REQUIRED');
      const review = reviewed(command.frameId);
      if (review.scene !== 'world') throw Error('BUDGET_REVIEW_REQUIRES_WORLD_FRAME');
      for (const key of ['anchor', 'floor', 'space']) str(review[key], 'WORLD_' + key.toUpperCase());
      const failedAttempts = p.attempts.filter(a => a.outcome !== 'progress').length;
      if (failedAttempts >= p.budget.maxAttempts) throw Error('FAILURE_BUDGET_CANNOT_BE_EXTENDED');
      const last = p.attempts.at(-1), movementProgress = p.attempts.filter(a => a.outcome === 'progress' && movement(a.action));
      if (last?.outcome !== 'progress' || !movementProgress.length) throw Error('RECENT_OBSERVED_MOVEMENT_PROGRESS_REQUIRED');
      if (state.frame.frameId === last.beforeFrameId || Date.parse(state.frame.capturedAt) < Date.parse(last.startedAt)) throw Error('NEW_POINT_PROGRESS_FRAME_REQUIRED');
      await verifyBinding({ input: true });
      const reviewedAtMs = now(), previous = effectiveBudget(p), startedAtMs = Date.parse(p.startedAt);
      const previousDeadlineMs = startedAtMs + previous.maxElapsedMs, deadlineMs = reviewedAtMs + command.remainingMs;
      if (deadlineMs <= previousDeadlineMs) throw Error('BUDGET_REVIEW_MUST_EXTEND_DEADLINE');
      const audit = { id: randomUUID(), at: new Date(reviewedAtMs).toISOString(), pointId: state.pointId,
        frameId: state.frame.frameId, evidence: [state.frame.file], evidenceSha256: state.frame.sha256,
        evidenceBasis: command.evidenceBasis, notes: command.notes, delayCost: command.delayCost,
        visualReview: structuredClone(review), binding: identity(state.session.binding),
        authority: 'explicit caller visual reassessment; no automatic budget renewal',
        originalStartedAt: p.startedAt, originalBudget: structuredClone(p.originalBudget ?? p.budget),
        previousDeadlineAt: new Date(previousDeadlineMs).toISOString(), deadlineAt: new Date(deadlineMs).toISOString(),
        elapsedWallMs: reviewedAtMs - startedAtMs, elapsedBeyondPreviousDeadlineMs: Math.max(0, reviewedAtMs - previousDeadlineMs),
        requestedRemainingMs: command.remainingMs, deadlineIncreaseMs: deadlineMs - previousDeadlineMs,
        attemptsAtReview: p.attempts.length, progressAttemptsAtReview: p.attempts.length - failedAttempts,
        failedOrUnknownAttemptsAtReview: failedAttempts, lastProgressAttemptId: last.id };
      p.originalBudget ??= structuredClone(p.budget); p.budgetReviews ??= []; p.budgetReviews.push(audit);
      event('point_budget_reviewed', { pointId: state.pointId, auditId: audit.id, frameId: state.frame.frameId, deadlineAt: audit.deadlineAt });
      await save(); return { ok: true, audit, effectiveBudget: effectiveBudget(p), inputSent: false };
    }
    if (command.op === 'calibrate') {
      await verifyBinding(); const review = reviewed(command.frameId);
      if (!['world', 'puzzle'].includes(review.scene)) throw Error('WORLD_OR_PUZZLE_CALIBRATION_REQUIRED');
      str(command.notes, 'DIRECTION_BASIS_NOTES');
      state.calibration = { sessionId: state.session.id, orientationEpoch: state.orientationEpoch, confirmed: true, evidence: [state.frame.file], notes: command.notes };
      event('direction_calibrated', { frameId: state.frame.frameId }); await save(); return { ok: true, calibration: state.calibration };
    }
    if (command.op === 'route') {
      point(); if (!command.segment || typeof command.segment !== 'object') throw Error('SEGMENT_REQUIRED');
      await evidenceFiles(command.segment.evidence); state.route = structuredClone(command.segment);
      event('route_selected', { segmentId: state.route.id, hypothesisId: state.route.hypothesisId }); await save(); return { ok: true, route: state.route };
    }
    if (command.op === 'loginAction') command = { ...command, op: 'step', purpose: 'login', transition: 'menu', action: { type: 'loginAction', loginAction: command.loginAction } };
    if (command.op !== 'step') throw Error('UNKNOWN_OPERATION');
    const p = point(); const review = reviewed(command.frameId);
    if (state.pendingAttemptId) throw Error('PENDING_ACTION_REVIEW_REQUIRED');
    const failedAttempts = p.attempts.filter(a => a.outcome !== 'progress').length;
    const pointBudget = effectiveBudget(p);
    if (failedAttempts >= pointBudget.maxAttempts || now() - Date.parse(p.startedAt) >= pointBudget.maxElapsedMs) throw Error('POINT_BUDGET_EXHAUSTED');
    str(command.expectedChange, 'EXPECTED_CHANGE');
    if (!PURPOSES.has(command.purpose)) throw Error('EXPLICIT_ALLOWED_PURPOSE_REQUIRED');
    const action = command.action; if (!action || typeof action !== 'object') throw Error('ACTION_REQUIRED');
    if (command.transition !== undefined && !['menu', 'teleport', 'orientation', 'floor'].includes(command.transition)) throw Error('INVALID_TRANSITION');
    if (action.type === 'key' && action.key === 'f' && command.purpose !== 'chest_interaction') throw Error('F_REQUIRES_REVIEWED_CHEST_INTERACTION');
    if (['wheel', 'drag'].includes(action.type) && !['map', 'menu'].includes(review.scene)) throw Error('MAP_OR_MENU_REQUIRED_FOR_WHEEL_OR_DRAG');
    if (action.type === 'loginAction' && command.purpose !== 'login') throw Error('LOGIN_PURPOSE_REQUIRED');
    const binding = await verifyBinding({ input: true, cloudUi: action.type === 'loginAction' || review.scene === 'home' && command.purpose === 'login' });
    if (['click', 'drag', 'wheel'].includes(action.type) && binding.diagnostics.hasLock !== false) {
      // Absolute coordinates become relative camera motion under Pointer Lock.
      // Scene review cannot establish browser lock state, including map/menu UI.
      // Do not release an unknown owner's lock or record an unissued attempt.
      const frameId = state.frame.frameId, hasLock = binding.diagnostics.hasLock;
      invalidate('coordinate_action_requires_unlocked_page');
      state.frame = null; state.review = null;
      event('coordinate_action_blocked', { frameId, scene: review.scene, actionType: action.type, hasLock: hasLock ?? null, inputSent: false });
      await save();
      throw Error(hasLock === true ? 'POINTER_LOCK_BLOCKS_COORDINATE_ACTION_USE_NORMAL_MENU_THEN_CAPTURE_REVIEW' : 'POINTER_LOCK_STATE_UNKNOWN_CAPTURE_REVIEW_REQUIRED');
    }
    const input = makeInput(action, binding);
    let segment = state.route, decision = null;
    if (movement(action)) {
      if (!segment) throw Error('MOVEMENT_ROUTE_REQUIRED');
      const { assessRouteStep } = await import(pathToFileURL(path.resolve(__dirname, '../scripts/exploration-route-guard.mjs')).href);
      const abandoned = p.attempts.filter(a => a.segmentId === segment.id && a.outcome === 'unknown');
      if (abandoned.length && !abandoned.some(a => a.hypothesisId === segment.hypothesisId)) {
        const priorEvidence = new Set(abandoned.flatMap(a => a.evidence));
        if (!segment.changedCondition || !segment.evidence.some(file => !priorEvidence.has(file))) throw Error('ABANDONED_ROUTE_REQUIRES_CHANGED_CONDITION_AND_EVIDENCE');
      }
      decision = assessRouteStep({ sessionId: state.session.id, pointId: state.pointId, now: stamp(), startedAt: p.startedAt,
        budget: { ...pointBudget, maxAttempts: pointBudget.maxAttempts + p.attempts.filter(a => a.outcome === 'progress').length },
        observation: { sessionId: state.session.id, reviewed: true, stable: review.stable, scene: review.scene, capturedAt: state.frame.capturedAt,
          evidence: [state.frame.file], feedback: review.progress, anchor: review.anchor, floor: review.floor, space: review.space, orientationEpoch: state.orientationEpoch },
        calibration: state.calibration, segment, attempts: p.attempts });
      if (!['short_probe_only', 'ready_for_segment'].includes(decision.decision)) return { ok: false, blocked: decision, inputSent: false };
      // The host accepts a bounded movement primitive; this reviewed session
      // authorizes the larger batch only after the full route guard succeeds.
      if (input.holdMs > 1000 && (segment.status !== 'verified' || decision.decision !== 'ready_for_segment')) throw Error('LONG_MOVEMENT_REQUIRES_VERIFIED_ROUTE');
    } else {
      segment = { id: command.segmentId ?? `ui:${action.type}:${action.key ?? action.operation ?? ''}`, hypothesisId: command.hypothesisId ?? 'initial' };
      const failed = p.attempts.filter(a => a.segmentId === segment.id && ['no_progress', 'unknown', 'reset'].includes(a.outcome));
      if (failed.some(a => a.hypothesisId === segment.hypothesisId)) throw Error('FAILED_HYPOTHESIS_REQUIRES_NEW_EVIDENCE');
      if (failed.length && !command.changedCondition) throw Error('CHANGED_CONDITION_REQUIRED');
    }
    const attempt = { id: randomUUID(), segmentId: str(segment.id, 'SEGMENT_ID'), hypothesisId: str(segment.hypothesisId, 'HYPOTHESIS_ID'),
      startedAt: stamp(), outcome: 'unknown', evidence: [state.frame.file], beforeFrameId: state.frame.frameId, beforeSha256: state.frame.sha256,
      expectedChange: command.expectedChange, action: structuredClone(action), purpose: command.purpose, decision, status: 'input_may_be_in_flight' };
    p.attempts.push(attempt); state.pendingAttemptId = attempt.id; state.review = null;
    if (command.transition || action.type === 'turn' || ['click', 'wheel', 'drag'].includes(action.type) && command.purpose !== 'chest_interaction' || action.type === 'key' && ['m', 'Escape'].includes(action.key)) invalidate(command.transition ?? action.type);
    event('action_committed', { attemptId: attempt.id, pointId: state.pointId }); await save();
    // Persist unknown before the network call. A crash cannot silently permit a retry.
    let result;
    try {
      result = await request('/task', input); attempt.returnedAt = stamp(); attempt.status = result.ok === false ? 'input_failed' : 'input_returned';
      attempt.transportResult = { ok: result.ok ?? true, error: result.error ?? null };
      attempt.resultFile = path.join(directory, 'actions', attempt.id + '.json'); await writeJson(attempt.resultFile, { input, result });
      const frame = await capture(binding, `after:${attempt.id}`); attempt.afterFrameId = frame.frameId;
      event('action_returned', { attemptId: attempt.id, ok: result.ok ?? true }); await save();
      return { ok: result.ok !== false, inputSent: true, status: 'review_required', attemptId: attempt.id, frame, resultFile: attempt.resultFile,
        result: { ok: result.ok, error: result.error, verified: result.verified, diagnostics: result.diagnostics,
          scopedStatus: result.scoped?.status, scopedCleanup: result.scopedCleanup,
          releaseObservation: result.releaseObservation ? { status: result.releaseObservation.status, elapsedMs: result.releaseObservation.elapsedMs,
            stableUnlockedMs: result.releaseObservation.stableUnlockedMs, samples: result.releaseObservation.samples.length } : undefined,
          camera: result.camera ? { state: result.camera.state, position: result.camera.position, availableDisplacement: result.camera.availableDisplacement } : undefined,
          control: result.control ? { state: result.control.state, position: result.control.position, browserVerified: result.control.browserVerified, key: result.control.key, holdMs: result.control.holdMs, released: result.control.released } : undefined } };
    } catch (error) {
      attempt.status = 'input_or_capture_failed'; attempt.error = error.message; event('action_failed', { attemptId: attempt.id, error: error.message }); await save(); throw error;
    }
  }
  async function run(command) {
    await fs.mkdir(directory, { recursive: true });
    const lockFile = stateFile + '.lock'; let lock;
    try { lock = await fs.open(lockFile, 'wx'); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        const owner = JSON.parse(await fs.readFile(lockFile, 'utf8'));
        if (Number.isSafeInteger(owner.pid) && owner.pid > 0) {
          try { process.kill(owner.pid, 0); } catch (probe) { stale = probe.code === 'ESRCH'; }
        }
      } catch {}
      if (!stale) throw Error('SESSION_COMMAND_IN_PROGRESS_OR_UNVERIFIED_LOCK');
      await fs.unlink(lockFile); lock = await fs.open(lockFile, 'wx');
    }
    await lock.writeFile(JSON.stringify({ pid: process.pid, at: stamp() }));
    try { return await execute(command); }
    finally { await lock.close(); await fs.unlink(lockFile); }
  }
  return { run };
}
module.exports = { createSession, createTransport };
