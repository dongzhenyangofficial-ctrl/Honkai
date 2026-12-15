import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep, basename } from 'node:path';
import { observeActionSequence, observeJumpSequence } from '../scripts/exploration-cua-observed-trace.mjs';
import { traceActionSequence, traceJumpSequence } from '../scripts/exploration-cua-action-trace.mjs';
import { captureFrame, captureBurst } from '../scripts/exploration-cua-capture.mjs';

const directory = await mkdtemp(join(tmpdir(), 'honkai-observation-test-'));
let passed = 0, nextId = 0;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const image = value => Uint8Array.from([0xff, 0xd8, 0xff, value]);
function mock({ values = [1, 2, 2, 3, 3], screenshotDelay = 0, inputDelay = 0, failInput = false, onScreenshot } = {}) {
  const state = { inputs: [], screenshots: 0, ax: 0, active: 0, overlap: false };
  const tab = { id: `mock-only-${++nextId}`,
    pressKey: async (_target, key, options) => {
      state.inputs.push({ type: 'key', key, ...options }); state.active++;
      try { if (inputDelay) await delay(inputDelay); if (failInput) throw new Error('mock input failure'); }
      finally { state.active--; }
    },
    click: async options => { state.inputs.push({ type: 'click', ...options }); state.active++; try { if (inputDelay) await delay(inputDelay); } finally { state.active--; } },
    getAXState: async () => { assert.equal(state.active, 0); state.ax++; },
    getScreenshot: async () => {
      state.overlap ||= state.active > 0;
      const index = state.screenshots++;
      onScreenshot?.(index);
      if (screenshotDelay) await delay(screenshotDelay);
      const value = values[Math.min(index, values.length - 1)];
      if (value instanceof Error) throw value;
      return image(value);
    },
  };
  return { tab, state };
}
const options = name => ({ outputDir: join(directory, name), label: name, sessionLabel: 'mock-session', sceneMode: 'world' });
const key = value => ({ type: 'key', key: value, durationMs: 20 });
const reviewReady = ({ frame, expectedSceneMode, phase }) => ({ frameId: frame.frameId, sceneMode: expectedSceneMode,
  ready: true, stable: true, progress: phase === 'after' ? 'observed' : null, notes: 'Explicit offline mock review only' });
function profile(tab) { return { id: 'offline-mouse-profile', tabId: tab.id, sessionLabel: 'mock-session', sceneMode: 'puzzle',
  viewport: [100, 100], declaredLiveConfirmed: true, confirmationSource: 'Offline test declaration; not actual live acceptance',
  bindings: { jump: { x: 20, y: 30, mouseButton: 'left', allowedCompanionKeys: ['s'] },
    dash: { x: 20, y: 30, mouseButton: 'right', allowedCompanionKeys: ['w'] } } }; }
async function test(name, run) { await run(); passed++; console.log(`PASS ${name}`); }
try {
  await test('invalid actions and missing readiness reject before screenshots/input', async () => {
    const { tab, state } = mock();
    for (const forbidden of ['f', 'enter', 'e']) await assert.rejects(() => observeActionSequence(tab, [key(forbidden)], { ...options('bad-key'), checkFrame: reviewReady }));
    await assert.rejects(() => observeActionSequence(tab, [key('w')], options('missing-review')), /checkFrame/);
    await assert.rejects(() => observeJumpSequence(tab, [{ key: 'space', durationMs: 20 }], { label: 'legacy-needs-confirmation', outputDir: directory }), /caller-confirmed/);
    assert.equal(state.inputs.length, 0); assert.equal(state.screenshots, 0);
  });
  await test('single call checkpoints capture after returned finite actions and report roundtrips', async () => {
    const { tab, state } = mock();
    const result = await observeActionSequence(tab, [key('w'), key('a')], { ...options('checked'), checkFrame: reviewReady });
    assert.equal(result.status, 'returned'); assert.equal(state.inputs.length, 2);
    assert.deepEqual(result.roundtrips, { input: 2, screenshot: 5, ax: 0 });
    assert.equal(state.ax, 0); assert.equal(result.checkpoints.length, 3);
    assert.equal(result.input_effect_status, 'caller_reviewed_not_independently_verified');
    for (const frame of result.frames.filter(x => x.phase === 'after')) {
      assert(Date.parse(frame.capture_started_at) >= Date.parse(frame.action_context.input_returned_at));
      assert.equal(frame.verified_result, null); assert.equal(frame.scene_mode_authority, 'caller-declared, not image-classified');
    }
    const saved = JSON.parse(await readFile(join(directory, 'checked', 'observation.json'), 'utf8'));
    assert.equal(saved.roundtrips.input, 2); assert.equal(saved.frames.length, 5);
  });
  await test('swallowed first input blocks the rest when caller sees no progress', async () => {
    const { tab, state } = mock({ values: [1, 1, 1] });
    const result = await observeActionSequence(tab, [key('w'), key('a')], { ...options('swallowed'), checkFrame: info => ({ ...reviewReady(info), progress: info.phase === 'after' ? 'none' : null }) });
    assert.equal(state.inputs.length, 1); assert.equal(result.status, 'stopped');
    assert.equal(result.stop_reason, 'input_progress_unconfirmed');
  });
  await test('identical encoded post frames block even an optimistic progress declaration', async () => {
    const { tab, state } = mock({ values: [1, 1, 1] });
    const result = await observeActionSequence(tab, [key('w'), key('a')], { ...options('unchanged'), checkFrame: reviewReady });
    assert.equal(state.inputs.length, 1); assert.equal(result.stop_reason, 'no_encoded_frame_change_after_action');
    assert.equal(result.content_summary.distinct_encoded_hashes, 1);
  });
  await test('changed image bytes alone never permit continuation', async () => {
    const { tab, state } = mock();
    const result = await observeActionSequence(tab, [key('w'), key('a')], { ...options('unknown-effect'), checkFrame: info => ({ ...reviewReady(info), progress: 'unknown' }) });
    assert.equal(state.inputs.length, 1); assert.equal(result.stop_reason, 'input_progress_unconfirmed');
  });
  await test('menu or unstable pre-frame blocks all input and persists not_started', async () => {
    const { tab, state } = mock();
    const result = await observeActionSequence(tab, [key('w')], { ...options('menu'), checkFrame: info => ({ ...reviewReady(info), sceneMode: 'menu' }) });
    assert.equal(result.status, 'stopped'); assert.equal(state.inputs.length, 0);
    assert.equal(JSON.parse(await readFile(join(directory, 'menu', 'input.json'), 'utf8')).status, 'not_started');
    const result2 = await observeActionSequence(tab, [key('w')], { ...options('unstable'), checkFrame: info => ({ ...reviewReady(info), stable: false }) });
    assert.equal(result2.stop_reason, 'readiness_or_stability_unconfirmed'); assert.equal(state.inputs.length, 0);
  });
  await test('post scene change and mismatched review frame block next action', async () => {
    for (const change of ['scene', 'frame']) {
      const { tab, state } = mock(); let beforeId;
      const result = await observeActionSequence(tab, [key('w'), key('a')], { ...options(`wrong-${change}`), checkFrame: info => {
        if (info.phase === 'before') beforeId = info.frame.frameId;
        return { ...reviewReady(info), ...(info.phase === 'after' ? change === 'scene' ? { sceneMode: 'map' } : { frameId: beforeId } : {}) };
      } });
      assert.equal(state.inputs.length, 1); assert.equal(result.status, 'stopped');
      assert.equal(result.stop_reason, change === 'scene' ? 'review_scene_mismatch' : 'review_frame_mismatch');
    }
  });
  await test('frame expires during review without sending input', async () => {
    const { tab, state } = mock();
    const result = await observeActionSequence(tab, [key('w')], { ...options('stale-review'), maxFrameAgeMs: 100, checkFrame: async info => { await delay(120); return reviewReady(info); } });
    assert.equal(state.inputs.length, 0); assert.equal(result.stop_reason, 'frame_expired_during_review');
  });
  await test('capture latency consumes the observation age budget', async () => {
    const { tab, state } = mock({ screenshotDelay: 120 });
    let reviewed = false;
    const result = await observeActionSequence(tab, [key('w')], { ...options('slow-capture'), maxFrameAgeMs: 100, checkFrame: info => { reviewed = true; return reviewReady(info); } });
    assert.equal(reviewed, false); assert.equal(state.inputs.length, 0); assert.equal(result.stop_reason, 'frame_request_age_exceeded');
  });
  await test('validated input snapshot resists caller mutation while capture is pending', async () => {
    const steps = [key('w'), key('a')];
    const { tab, state } = mock({ onScreenshot: index => { if (index === 0) { steps[0].key = 'f'; steps[1].durationMs = 9000; steps.push(key('e')); } } });
    const result = await observeActionSequence(tab, steps, { ...options('snapshot'), checkFrame: reviewReady });
    assert.equal(result.status, 'returned'); assert.deepEqual(state.inputs.map(x => x.key), ['w', 'a']);
    assert.deepEqual(state.inputs.map(x => x.durationMs), [20, 20]);
  });
  await test('mouse jump/dash binding supports S+left and W+right 1200ms without remapping Space', async () => {
    const { tab, state } = mock();
    const result = await traceActionSequence(tab, [{ type: 'click', binding: 'jump', key: 's', durationMs: 100 }, { type: 'click', binding: 'dash', key: 'w', durationMs: 1200 }], { label: 'bound mouse', sessionLabel: 'mock-session', sceneMode: 'puzzle', inputProfile: profile(tab) });
    assert.equal(result.status, 'returned'); assert.equal(result.requested_duration_ms, 1300);
    assert.deepEqual(state.inputs, [{ type: 'click', x: 20, y: 30, mouseButton: 'left', key: 's', durationMs: 100 }, { type: 'click', x: 20, y: 30, mouseButton: 'right', key: 'w', durationMs: 1200 }]);
    await traceJumpSequence(tab, [{ key: 'space', durationMs: 20 }], { label: 'historical keyboard' });
    assert.equal(state.inputs.at(-1).type, 'key'); assert.equal(state.inputs.at(-1).key, 'Space');
    await assert.rejects(() => traceJumpSequence(tab, [{ key: 'space', durationMs: 1200 }], { label: 'old budget' }));
  });
  await test('click profile is mandatory and bound to current tab/session/scene/viewport/chord', async () => {
    const { tab, state } = mock(); const steps = [{ type: 'click', binding: 'jump', durationMs: 100 }];
    const base = { label: 'bad profile', sessionLabel: 'mock-session', sceneMode: 'puzzle' };
    await assert.rejects(() => traceActionSequence(tab, steps, base), /no inferred bindings/);
    for (const modified of [{ tabId: 'other' }, { sessionLabel: 'other' }, { sceneMode: 'world' }, { declaredLiveConfirmed: false }, { bindings: {} }, { bindings: { jump: { x: 100, y: 30, mouseButton: 'left' } } }]) {
      await assert.rejects(() => traceActionSequence(tab, steps, { ...base, inputProfile: { ...profile(tab), ...modified } }));
    }
    await assert.rejects(() => traceActionSequence(tab, [{ ...steps[0], key: 'w' }], { ...base, inputProfile: profile(tab) }), /not explicitly bound/);
    assert.equal(state.inputs.length, 0);
  });
  await test('generic step/total/screenshot budgets stay bounded before observation', async () => {
    const { tab, state } = mock();
    await assert.rejects(() => observeActionSequence(tab, [{ ...key('w'), durationMs: 2001 }], { ...options('too-long'), checkFrame: reviewReady }));
    await assert.rejects(() => observeActionSequence(tab, Array.from({ length: 3 }, () => ({ ...key('w'), durationMs: 1500 })), { ...options('too-much'), checkFrame: reviewReady }));
    await assert.rejects(() => observeActionSequence(tab, [key('w'), key('a')], { ...options('too-few-captures'), maxCaptures: 4, checkFrame: reviewReady }));
    await assert.rejects(() => observeActionSequence(tab, [key('w')], { ...options('world-continuous'), mode: 'continuous-diagnostic', continuousDiagnosticConfirmed: true }));
    assert.equal(state.inputs.length, 0); assert.equal(state.screenshots, 0);
  });
  await test('continuous puzzle diagnostic joins bounded sampling without per-airborne review', async () => {
    const { tab, state } = mock({ inputDelay: 25, screenshotDelay: 2, values: [1] });
    const result = await observeJumpSequence(tab, [{ key: 'space', durationMs: 50 }, { key: 'release', durationMs: 20 }, { key: 'a+space', durationMs: 50 }], {
      label: 'offline airborne', outputDir: join(directory, 'continuous'), continuousDiagnosticConfirmed: true, maxCaptures: 12,
    });
    assert.equal(result.status, 'returned'); assert.equal(state.overlap, true); assert.equal(state.active, 0);
    assert.equal(state.inputs.length, 2); assert.equal(state.inputs[1].key, 'a+Space'); assert.equal(result.input.steps[1].input_key, null);
    assert.equal(result.input_effect_status, 'unverified'); assert(result.frames.length <= 12); assert.equal(state.ax, 0);
  });
  await test('concurrent capture failure stops the next key only after in-flight key returns', async () => {
    const { tab, state } = mock({ inputDelay: 30, screenshotDelay: 1, values: [1, new Error('mock sampling failure'), 2] });
    let failure;
    await assert.rejects(async () => { try { await observeJumpSequence(tab, [{ key: 'space', durationMs: 100 }, { key: 'space', durationMs: 100 }], { label: 'sample-failure', outputDir: join(directory, 'sample-failure'), continuousDiagnosticConfirmed: true }); } catch (error) { failure = error.observation; throw error; } });
    assert.equal(state.inputs.length, 1); assert.equal(state.active, 0); assert.equal(failure.input.steps[0].status, 'returned');
    assert.equal(failure.input.status, 'stopped'); assert.equal(failure.status, 'failed');
  });
  await test('checkpoint screenshot failure blocks remaining keys and preserves failed log', async () => {
    const { tab, state } = mock({ values: [1, new Error('mock after-frame failure')] });
    await assert.rejects(() => observeActionSequence(tab, [key('w'), key('a')], { ...options('post-failure'), checkFrame: reviewReady }));
    assert.equal(state.inputs.length, 1); assert.equal(state.active, 0);
    const saved = JSON.parse(await readFile(join(directory, 'post-failure', 'input.json'), 'utf8'));
    assert.equal(saved.status, 'failed'); assert.equal(saved.steps[0].status, 'returned');
  });
  await test('input errors stop immediately and persist the attempted step', async () => {
    const { tab, state } = mock({ failInput: true });
    await assert.rejects(() => traceJumpSequence(tab, [{ key: 'space', durationMs: 20 }, { key: 'space', durationMs: 20 }], { label: 'stop-input', outputPath: join(directory, 'input-failure.json') }));
    assert.equal(state.inputs.length, 1); assert.equal(state.active, 0);
    assert.equal(JSON.parse(await readFile(join(directory, 'input-failure.json'), 'utf8')).steps[0].status, 'failed');
  });
  await test('caller stop does not cancel an already submitted finite command', async () => {
    let finish;
    const controller = new AbortController(); let calls = 0;
    const tab = { id: 'mock-boundary', pressKey: async () => { calls++; await new Promise(resolve => { finish = resolve; }); } };
    const running = traceActionSequence(tab, [key('w'), key('a')], { label: 'boundary', sessionLabel: 'mock-session', sceneMode: 'world', signal: controller.signal });
    assert.equal(calls, 1); controller.abort('mock stop'); assert.equal(calls, 1);
    finish(); const result = await running;
    assert.equal(result.status, 'stopped'); assert.equal(result.steps[0].status, 'returned'); assert.equal(calls, 1);
  });
  await test('second input trace on same tab is refused and writer lock is released', async () => {
    let finish; let calls = 0;
    const tab = { id: 'mock-exclusive', pressKey: async () => { calls++; if (calls === 1) await new Promise(resolve => { finish = resolve; }); } };
    const running = traceJumpSequence(tab, [{ key: 'space', durationMs: 20 }], { label: 'first writer' });
    await assert.rejects(() => traceJumpSequence(tab, [{ key: 'space', durationMs: 20 }], { label: 'second writer' }), /already active/);
    assert.equal(calls, 1); finish(); await running;
    await traceJumpSequence(tab, [{ key: 'space', durationMs: 20 }], { label: 'later writer' }); assert.equal(calls, 2);
  });
  await test('capture metadata separates intent/declaration from results and detects encoded repeats', async () => {
    const { tab } = mock({ values: [1] });
    const frames = await captureBurst(tab, { feedDir: join(directory, 'metadata'), sessionLabel: 'mock-session', sceneMode: 'world', intentLabel: 'F-ready' }, 3);
    assert.equal(new Set(frames.map(x => x.frameId)).size, 3);
    assert.equal(new Set(frames.map(x => x.metadata.content_sha256)).size, 1);
    assert.equal(frames[1].metadata.same_content_as_previous, true);
    assert.equal(frames[0].metadata.intent_label, 'F-ready'); assert.equal(frames[0].metadata.observation_result, 'unreviewed');
    assert.equal(frames[0].metadata.verified_result, null); assert.equal(frames[0].metadata.cloud_frame_freshness, 'unknown');
    assert.equal(frames[0].metadata.scene_mode, 'world'); assert.match(frames[0].metadata.scene_mode_authority, /caller-declared/);
    const saved = JSON.parse(await readFile(frames[1].sidecarPath, 'utf8'));
    assert.equal(saved.previous_frame_id, frames[0].frameId); assert.equal(saved.content_sha256, frames[0].metadata.content_sha256);
  });
  await test('cross-session previous frames reject before screenshot', async () => {
    const { tab, state } = mock();
    await assert.rejects(() => captureFrame(tab, { feedDir: join(directory, 'mismatch'), sessionLabel: 'mock-session', previousFrame: { tab_id: tab.id, session_label: 'other' } }), /mismatch/);
    assert.equal(state.screenshots, 0);
  });
  await test('AX roundtrip is explicit optional observation, never readiness proof', async () => {
    const { tab, state } = mock();
    const result = await observeActionSequence(tab, [key('w')], { ...options('ax-explicit'), checkFrame: reviewReady, readAX: true });
    assert.equal(state.ax, 1); assert.equal(result.roundtrips.ax, 1);
  });
  const initialDecision = frame => ({ frameId: frame.frameId, sceneMode: 'world', ready: true,
    stable: true, progress: frame.metadata.action_context ? 'observed' : null, notes: 'Explicit offline receipt review' });
  const makeReceipt = tab => captureFrame(tab, { feedDir: join(directory, 'receipts'), sessionLabel: 'mock-session', sceneMode: 'world' });
  await test('reviewed current receipt executes one finite action then returns review_required', async () => {
    const { tab, state } = mock(); const frame = await makeReceipt(tab);
    const result = await observeActionSequence(tab, [key('w'), key('a')], { ...options('manual-one'), initialFrame: frame, initialReview: initialDecision(frame) });
    assert.equal(result.status, 'review_required'); assert.equal(result.input_effect_status, 'awaiting_caller_review');
    assert.equal(state.inputs.length, 1); assert.equal(result.roundtrips.screenshot, 2);
    assert.equal(result.reused_initial_frame_id, frame.frameId); assert.equal(result.reviewFrame, result.lastFrame);
    assert.equal(result.reviewFrame.metadata.action_context.action_type, 'key');
  });
  await test('manual next call can reuse the newly reviewed ending receipt without a new pre-shot', async () => {
    const { tab, state } = mock(); const frame = await makeReceipt(tab);
    const first = await observeActionSequence(tab, [key('w')], { ...options('manual-first'), initialFrame: frame, initialReview: initialDecision(frame) });
    const second = await observeActionSequence(tab, [key('a')], { ...options('manual-next'), initialFrame: first.reviewFrame, initialReview: initialDecision(first.reviewFrame) });
    assert.equal(first.status, 'review_required'); assert.equal(second.status, 'review_required');
    assert.deepEqual(state.inputs.map(x => x.key), ['w', 'a']); assert.equal(second.roundtrips.screenshot, 2);
    assert.equal(state.screenshots, 5); assert.equal(second.reused_initial_frame_id, first.reviewFrame.frameId);
  });
  await test('serialized or fabricated history frame cannot authorize input', async () => {
    const { tab, state } = mock(); const frame = await makeReceipt(tab);
    await assert.rejects(() => observeActionSequence(tab, [key('w')], { ...options('fake-receipt'), initialFrame: structuredClone(frame), initialReview: initialDecision(frame) }), /runtime capture receipt/);
    assert.equal(state.inputs.length, 0); assert.equal(state.screenshots, 1);
  });
  await test('receipt reuse rejects another tab/session or declared scene', async () => {
    const { tab, state } = mock(); const frame = await makeReceipt(tab); const other = mock();
    await assert.rejects(() => observeActionSequence(other.tab, [key('w')], { ...options('receipt-tab'), initialFrame: frame, initialReview: initialDecision(frame) }), /mismatch/);
    await assert.rejects(() => observeActionSequence(tab, [key('w')], { ...options('receipt-session'), sessionLabel: 'other', initialFrame: frame, initialReview: initialDecision(frame) }), /mismatch/);
    await assert.rejects(() => observeActionSequence(tab, [key('w')], { ...options('receipt-scene'), sceneMode: 'puzzle', initialFrame: frame, initialReview: initialDecision(frame) }), /mismatch/);
    assert.equal(state.inputs.length, 0); assert.equal(other.state.inputs.length, 0);
  });
  await test('expired manually reviewed receipt does not become fresh by reuse', async () => {
    const { tab, state } = mock(); const frame = await makeReceipt(tab); await delay(120);
    const result = await observeActionSequence(tab, [key('w')], { ...options('expired-receipt'), maxFrameAgeMs: 100, initialFrame: frame, initialReview: initialDecision(frame) });
    assert.equal(result.status, 'stopped'); assert.equal(result.stop_reason, 'frame_request_age_exceeded');
    assert.equal(state.inputs.length, 0); assert.equal(result.roundtrips.screenshot, 0);
  });
  await test('manual ending receipt must confirm previous action progress before next input', async () => {
    const { tab, state } = mock(); const frame = await makeReceipt(tab);
    const first = await observeActionSequence(tab, [key('w')], { ...options('receipt-progress-first'), initialFrame: frame, initialReview: initialDecision(frame) });
    const second = await observeActionSequence(tab, [key('a')], { ...options('receipt-progress-none'), initialFrame: first.reviewFrame,
      initialReview: { ...initialDecision(first.reviewFrame), progress: 'none' } });
    assert.equal(second.status, 'stopped'); assert.equal(second.stop_reason, 'previous_action_progress_unconfirmed'); assert.equal(state.inputs.length, 1);
  });
  await test('unchanged after-action receipt cannot be optimistic readiness for the next input', async () => {
    const { tab, state } = mock({ values: [1] }); const frame = await makeReceipt(tab);
    const first = await observeActionSequence(tab, [key('w')], { ...options('receipt-no-change-first'), initialFrame: frame, initialReview: initialDecision(frame) });
    assert.equal(first.status, 'stopped'); assert.equal(first.stop_reason, 'no_encoded_frame_change_after_action');
    const second = await observeActionSequence(tab, [key('a')], { ...options('receipt-no-change-next'), initialFrame: first.reviewFrame, initialReview: initialDecision(first.reviewFrame) });
    assert.equal(second.stop_reason, 'previous_action_has_no_encoded_frame_change'); assert.equal(state.inputs.length, 1);
  });
  await test('issued receipt timing and declaration are immutable', async () => {
    const { tab } = mock(); const frame = await makeReceipt(tab);
    assert(Object.isFrozen(frame)); assert(Object.isFrozen(frame.metadata));
    assert.throws(() => { frame.metadata.capture_started_at = new Date().toISOString(); }, TypeError);
    assert.throws(() => { frame.metadata.verified_result = 'F-ready'; }, TypeError);
    assert.equal(frame.metadata.verified_result, null);
  });
  await test('caller selects scene-specific positive request-age budget without a global 15-second ceiling', async () => {
    const { tab, state } = mock(); const frame = await makeReceipt(tab);
    const result = await observeActionSequence(tab, [key('w')], { ...options('explicit-age-budget'), maxFrameAgeMs: 60000,
      initialFrame: frame, initialReview: initialDecision(frame) });
    assert.equal(result.status, 'review_required'); assert.equal(state.inputs.length, 1);
    const beforeCalls = state.screenshots;
    for (const invalid of [0, -1, 1.5, Infinity, NaN]) await assert.rejects(() => observeActionSequence(tab, [key('w')], {
      ...options('invalid-age-budget'), maxFrameAgeMs: invalid, checkFrame: reviewReady,
    }), /positive safe integer/);
    assert.equal(state.inputs.length, 1); assert.equal(state.screenshots, beforeCalls);
  });
  console.log(`PASS: ${passed} offline cases; no browser/UI/game connection`);
} finally {
  const checked = resolve(directory), intended = resolve(tmpdir()) + sep;
  if (!checked.startsWith(intended) || !basename(checked).startsWith('honkai-observation-test-')) throw new Error('Unsafe temporary cleanup path');
  await rm(checked, { recursive: true, force: true });
}
