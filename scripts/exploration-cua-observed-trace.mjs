// One caller-bound input writer. Screenshots/reviews are bounded checkpoints,
// not a second controller or an automatic scene/position/reward recognizer.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { traceActionSequence, validateActionSequence, validateJumpSequence } from './exploration-cua-action-trace.mjs';
import { captureFrame, assertCaptureReceipt } from './exploration-cua-capture.mjs';

const ageOf = frame => Date.now() - Date.parse(frame.metadata.capture_started_at);
export async function observeActionSequence(tab, steps, {
  outputDir, label, sessionLabel, sceneMode, inputProfile,
  mode = 'checkpointed', checkFrame, continuousDiagnosticConfirmed = false,
  initialFrame, initialReview,
  maxCaptures = 20, postCaptures = 2, maxFrameAgeMs = 5000, readAX = false, signal,
} = {}) {
  const plan = validateActionSequence(tab, steps, { label, sessionLabel, sceneMode, inputProfile });
  if (typeof tab.getScreenshot !== 'function') throw new Error('Bound documented CUA screenshot required');
  if (typeof outputDir !== 'string' || !outputDir.trim()) throw new Error('outputDir required');
  if (!['checkpointed', 'continuous-diagnostic'].includes(mode)) throw new Error('Invalid observation mode');
  if (initialFrame != null) assertCaptureReceipt(tab, initialFrame, { sessionLabel, sceneMode });
  if (initialReview != null && (initialFrame == null || typeof initialReview !== 'object' || Array.isArray(initialReview))) throw new Error('initialReview requires the current capture receipt');
  if (mode === 'checkpointed' && typeof checkFrame !== 'function' && (initialFrame == null || initialReview == null)) {
    throw new Error('Checkpointed actions require checkFrame or an explicitly reviewed current capture receipt; no inferred readiness');
  }
  if (mode === 'continuous-diagnostic' && (sceneMode !== 'puzzle' || continuousDiagnosticConfirmed !== true)) {
    throw new Error('Continuous diagnostic requires caller-confirmed puzzle mode; world/menu transitions use checkpoints');
  }
  if (checkFrame != null && typeof checkFrame !== 'function') throw new Error('checkFrame must be a function');
  if (!Number.isInteger(postCaptures) || postCaptures < 2 || postCaptures > 4) throw new Error('postCaptures must be 2..4');
  if (!Number.isInteger(maxCaptures) || maxCaptures < 3 || maxCaptures > 20) throw new Error('maxCaptures must be a total budget of 3..20');
  if (mode === 'checkpointed' && 1 + plan.steps.length * postCaptures > maxCaptures) throw new Error('Capture budget cannot cover all planned checkpoints');
  if (!Number.isSafeInteger(maxFrameAgeMs) || maxFrameAgeMs <= 0) throw new Error('maxFrameAgeMs must be an explicit positive safe integer local-request age budget');
  if (typeof readAX !== 'boolean' || (readAX && typeof tab.getAXState !== 'function')) throw new Error('Explicit readAX requires bound getAXState');
  if (signal != null && (typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function')) throw new Error('AbortSignal required');
  await mkdir(outputDir, { recursive: true });
  const started = performance.now();
  const result = { schema_version: 1, label, label_authority: 'caller-declared intent, not an observation result',
    session_label: sessionLabel, tab_id: String(tab.id), mode, declared_scene_mode: sceneMode,
    scene_mode_authority: 'caller-declared; reviewers provide explicit claims, tool does not classify images',
    requested_duration_ms: plan.requestedDuration, status: 'running', input_effect_status: 'unverified',
    reused_initial_frame_id: initialFrame?.frameId ?? null,
    input: null, errors: [], frames: [], checkpoints: [],
    roundtrips: { input: 0, screenshot: 0, ax: 0 },
    timings: { screenshot_ms: 0, review_ms: 0 },
    limitations: ['Screenshot request/return times do not establish cloud frame freshness',
      'Byte changes do not prove movement, landing, arrival or rewards',
      'Review claims belong to the supplied caller, not an automatic game recognizer',
      'Stop is checked after finite actions return; a submitted command is not cancelled mid-call'],
  };
  const frames = [];
  const controller = new AbortController();
  const externalStop = () => controller.abort(signal.reason ?? 'Caller stop requested');
  if (signal?.aborted) externalStop();
  signal?.addEventListener('abort', externalStop, { once: true });
  const inputPath = join(outputDir, 'input.json');
  const options = { label, sessionLabel, sceneMode, inputProfile: plan.inputProfile, signal: controller.signal, outputPath: inputPath };
  let acceptedFrame = null;
  let checkpointReason = null;
  const suppliedReview = initialReview == null ? null : structuredClone(initialReview);
  async function capture(phase, actionContext = null) {
    if (result.roundtrips.screenshot >= maxCaptures) throw new Error('Total screenshot budget exhausted');
    result.roundtrips.screenshot++;
    const start = performance.now();
    try {
      const frame = await captureFrame(tab, { feedDir: join(outputDir, 'frames'), sessionLabel, sceneMode,
        intentLabel: label, phase, previousFrame: frames.at(-1), actionContext });
      frames.push(frame);
      return frame;
    } finally { result.timings.screenshot_ms += Math.round(performance.now() - start); }
  }
  async function review(frame, details) {
    let decision = null;
    let reason = null;
    const initialAge = ageOf(frame);
    if (!Number.isFinite(initialAge) || initialAge < 0 || initialAge > maxFrameAgeMs) reason = 'frame_request_age_exceeded';
    else if (details.phase === 'after' && !checkFrame) {
      reason = details.step.type !== 'release'
          && details.frames.every(x => x.metadata.content_sha256 === details.before.metadata.content_sha256)
        ? 'no_encoded_frame_change_after_action' : 'post_review_required';
      result.reviewFrame = frame;
    } else {
      const start = performance.now();
      try { decision = details.phase === 'before' && suppliedReview != null
        ? suppliedReview : await checkFrame({ ...details, frame, expectedSceneMode: sceneMode }); }
      finally { result.timings.review_ms += Math.round(performance.now() - start); }
      const age = ageOf(frame);
      if (age < 0 || age > maxFrameAgeMs) reason = 'frame_expired_during_review';
      else if (!decision || decision.frameId !== frame.frameId) reason = 'review_frame_mismatch';
      else if (decision.sceneMode !== sceneMode) reason = 'review_scene_mismatch';
      else if (decision.ready !== true || decision.stable !== true) reason = 'readiness_or_stability_unconfirmed';
      else if (!(typeof decision.notes === 'string' && decision.notes.trim())
          && !(Array.isArray(decision.notes) && decision.notes.some(x => typeof x === 'string' && x.trim()))) reason = 'review_evidence_notes_required';
      else if (details.phase === 'before' && frame.metadata.action_context
          && frame.metadata.action_context.action_type !== 'release' && decision.progress !== 'observed') reason = 'previous_action_progress_unconfirmed';
      else if (details.phase === 'before' && frame.metadata.action_context
          && frame.metadata.action_context.action_type !== 'release'
          && frame.metadata.content_sha256 === frame.metadata.action_context.before_content_sha256) reason = 'previous_action_has_no_encoded_frame_change';
      else if (details.phase === 'after' && details.step.type !== 'release' && decision.progress !== 'observed') reason = 'input_progress_unconfirmed';
      else if (details.phase === 'after' && details.step.type !== 'release'
          && details.frames.every(x => x.metadata.content_sha256 === details.before.metadata.content_sha256)) reason = 'no_encoded_frame_change_after_action';
    }
    result.checkpoints.push({ phase: details.phase, step_index: details.stepIndex ?? null, frame_id: frame.frameId,
      frame_request_age_ms: Math.max(0, ageOf(frame)), decision: decision == null ? null : {
        frameId: decision.frameId, sceneMode: decision.sceneMode, ready: decision.ready,
        stable: decision.stable, progress: decision.progress ?? null, notes: decision.notes ?? null },
      decision_authority: 'caller-supplied review; not independently image-verified by this tool',
      accepted: reason === null, reason });
    if (reason) { checkpointReason = reason; result.reviewFrame = frame; return false; }
    acceptedFrame = frame;
    return true;
  }
  try {
    const before = initialFrame ?? await capture('before');
    if (initialFrame) frames.push(initialFrame);
    let ready = !controller.signal.aborted;
    if (ready && (checkFrame || suppliedReview)) ready = await review(before, { phase: 'before', frames: [before] });
    if (mode === 'checkpointed' && !ready) {
      result.status = 'stopped'; result.stop_reason = checkpointReason ?? 'Caller stop requested before input';
    } else if (!ready) { result.status = 'stopped'; result.stop_reason = checkpointReason ?? 'Caller stop requested before input'; }
    else if (mode === 'checkpointed') {
      result.input = await traceActionSequence(tab, plan.steps, { ...options,
        beforeStep: async () => {
          const age = acceptedFrame ? ageOf(acceptedFrame) : Infinity;
          if (age < 0 || age > maxFrameAgeMs) { checkpointReason = 'accepted_frame_expired_before_next_action'; return false; }
          return true;
        },
        afterStep: async ({ index, step, entry }) => {
          const previous = acceptedFrame;
          const post = [];
          for (let count = 0; count < postCaptures; count++) post.push(await capture('after', {
            stepIndex: index, inputReturnedAt: entry.ended_at, actionType: step.type, beforeContentSha256: previous.metadata.content_sha256,
          }));
          return review(post.at(-1), { phase: 'after', stepIndex: index, step, entry, frames: post, before: previous });
        },
      });
      result.status = result.input.status;
      result.stop_reason = checkpointReason ?? result.input.stop_reason;
      if (checkpointReason === 'post_review_required') {
        result.status = 'review_required'; result.input_effect_status = 'awaiting_caller_review';
      }
      if (result.status === 'returned') result.input_effect_status = 'caller_reviewed_not_independently_verified';
    } else {
      let inputDone = false;
      const input = traceActionSequence(tab, plan.steps, options).finally(() => { inputDone = true; });
      const sample = (async () => {
        try {
          while (!inputDone && result.roundtrips.screenshot < maxCaptures - postCaptures) await capture('during');
        } catch (error) { controller.abort(error); throw error; }
      })();
      const outcomes = await Promise.allSettled([input, sample]);
      if (outcomes[0].status === 'fulfilled') result.input = outcomes[0].value;
      else { result.input = outcomes[0].reason.trace ?? null; result.errors.push(String(outcomes[0].reason.message || outcomes[0].reason)); }
      if (outcomes[1].status === 'rejected') result.errors.push(String(outcomes[1].reason.message || outcomes[1].reason));
      // Both branches are joined before return. Capture failure only blocks the
      // next unsubmitted action; it does not undo the in-flight one.
      for (let count = 0; count < postCaptures; count++) {
        try { await capture('after'); } catch (error) { result.errors.push(`Post observation: ${error.message || error}`); break; }
      }
      result.status = result.errors.length ? 'failed' : result.input.status;
      result.stop_reason = result.input?.stop_reason;
    }
    if (readAX) {
      result.roundtrips.ax++;
      try { await tab.getAXState(); } catch (error) { result.errors.push(`AX observation: ${error.message || error}`); result.status = 'failed'; }
    }
  } catch (error) {
    result.input = error.trace ?? result.input;
    result.status = 'failed'; result.errors.push(String(error.message || error));
  } finally { signal?.removeEventListener('abort', externalStop); }
  result.roundtrips.input = result.input?.roundtrips ?? 0;
  result.lastFrame = frames.at(-1) ?? null;
  result.frames = frames.map(frame => ({ imagePath: frame.imagePath, sidecarPath: frame.sidecarPath, ...frame.metadata }));
  result.content_summary = { captured_files: frames.length,
    reused_file_count: initialFrame ? 1 : 0,
    distinct_encoded_hashes: new Set(frames.map(x => x.metadata.content_sha256)).size,
    repeated_encoded_frames: frames.filter(x => x.metadata.same_content_as_previous === true).length,
    interpretation: 'encoded screenshot byte counts only; not cloud frame rate, movement or stable landing' };
  result.elapsed_ms = Math.round(performance.now() - started);
  if (result.input === null) await writeFile(inputPath, JSON.stringify({ schema_version: 1, label,
    status: 'not_started', steps: [], reason: result.stop_reason ?? result.errors[0] }, null, 2) + '\n', 'utf8');
  await writeFile(join(outputDir, 'observation.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');
  if (result.status === 'failed') {
    const error = new Error(`Observed sequence failed; inspect ${join(outputDir, 'observation.json')}`);
    error.observation = result;
    throw error;
  }
  return result;
}

// Keyboard JUMP remains a distinct, historical configuration. Continuous
// sampling must be explicitly requested/confirmed; never guess mouse controls.
export async function observeJumpSequence(tab, steps, options = {}) {
  validateJumpSequence(steps, options.label);
  const actions = steps.map(step => step.key === 'release'
    ? { type: 'release', durationMs: step.durationMs }
    : { type: 'key', key: step.key, durationMs: step.durationMs });
  return observeActionSequence(tab, actions, { ...options, sceneMode: options.sceneMode ?? 'puzzle',
    sessionLabel: options.sessionLabel ?? options.label, mode: options.mode ?? 'continuous-diagnostic' });
}
