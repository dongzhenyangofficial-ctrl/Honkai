// Caller-bound CUA only. Returned input is not verified game movement.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const jumpKeys = new Set(['a', 'd', 'space', 'a+space', 'd+space', 'release']);
const navigationKeys = new Set(['w', 'a', 's', 'd', 'space', 'shift']);
const activeInputTabs = new Set();
const textRequired = (value, name) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 300) throw new Error(`${name} required (1..300 characters)`);
  return value;
};
function keyChord(key) {
  textRequired(key, 'Navigation key');
  const keys = key.toLowerCase().split('+');
  if (keys.length > 3 || new Set(keys).size !== keys.length || keys.some(x => !navigationKeys.has(x))) {
    throw new Error('Only explicit WASD/Space/Shift navigation chords allowed');
  }
  return keys.map(x => x === 'space' ? 'Space' : x === 'shift' ? 'Shift' : x).join('+');
}
function duration(step, maximum) {
  if (!Number.isInteger(step.durationMs) || step.durationMs < 20 || step.durationMs > maximum) {
    throw new Error(`Step duration must be 20..${maximum} ms`);
  }
}
function boundedSteps(steps, label) {
  textRequired(label, 'Diagnostic intent label');
  if (!Array.isArray(steps) || !steps.length || steps.length > 8) throw new Error('Use 1..8 steps');
  if (steps.some(x => !x || typeof x !== 'object' || Array.isArray(x))) throw new Error('Steps must be objects');
}
function budget(steps) {
  const value = steps.reduce((total, step) => total + step.durationMs, 0);
  if (value > 4000) throw new Error('Diagnostic duration budget exceeded');
  return value;
}

export function validateJumpSequence(steps, label) {
  boundedSteps(steps, label);
  for (const step of steps) {
    if (!jumpKeys.has(step.key)) throw new Error('Only legacy JUMP movement/jump/release steps allowed');
    duration(step, step.key === 'release' ? 250 : 1000);
  }
  return budget(steps);
}

// Coordinates and gameplay meanings are explicitly declared for this session.
// The tool validates this declaration; it does not independently verify it live.
export function validateActionSequence(tab, steps, {
  label, sessionLabel, sceneMode, inputProfile,
} = {}) {
  if (!tab || tab.id == null) throw new Error('Caller-bound CUA tab required');
  boundedSteps(steps, label);
  textRequired(sessionLabel, 'sessionLabel');
  if (!['world', 'puzzle'].includes(sceneMode)) throw new Error('Navigation actions require world or puzzle declaration');
  const snapshot = steps.map(step => ({ ...step }));
  let profile = null;
  if (snapshot.some(step => step.type === 'click')) {
    if (!inputProfile || inputProfile.declaredLiveConfirmed !== true) throw new Error('Explicit caller-confirmed live click inputProfile required; no inferred bindings');
    textRequired(inputProfile.id, 'inputProfile.id');
    textRequired(inputProfile.confirmationSource, 'inputProfile.confirmationSource');
    if (String(inputProfile.tabId) !== String(tab.id) || inputProfile.sessionLabel !== sessionLabel || inputProfile.sceneMode !== sceneMode) {
      throw new Error('Input profile tab/session/scene mismatch');
    }
    if (!Array.isArray(inputProfile.viewport) || inputProfile.viewport.length !== 2
        || !inputProfile.viewport.every(v => Number.isFinite(v) && v > 0)) throw new Error('Input profile observed viewport required');
    profile = structuredClone(inputProfile);
  }
  const planned = snapshot.map(step => {
    if (step.type === 'release') {
      duration(step, 250);
      return { type: 'release', durationMs: step.durationMs };
    }
    duration(step, 2000);
    if (step.type === 'key') {
      return { type: 'key', key: step.key, durationMs: step.durationMs, inputKey: keyChord(step.key) };
    }
    if (step.type !== 'click' || !['jump', 'dash'].includes(step.binding)) throw new Error('Use navigation key, release, or explicitly bound jump/dash click');
    const binding = profile.bindings?.[step.binding];
    if (!binding || !['left', 'right'].includes(binding.mouseButton)) throw new Error(`Missing explicit ${step.binding} mouse binding`);
    if (![binding.x, binding.y].every(Number.isFinite) || binding.x < 0 || binding.y < 0
        || binding.x >= profile.viewport[0] || binding.y >= profile.viewport[1]) throw new Error('Click binding outside declared observed viewport');
    const inputKey = step.key == null ? null : keyChord(step.key);
    if (inputKey !== null) {
      if (!Array.isArray(binding.allowedCompanionKeys)
          || !binding.allowedCompanionKeys.some(key => keyChord(key) === inputKey)) throw new Error('Click companion key was not explicitly bound');
    }
    return { type: 'click', binding: step.binding, key: step.key ?? null, durationMs: step.durationMs,
      inputKey, click: { x: binding.x, y: binding.y, mouseButton: binding.mouseButton } };
  });
  if (planned.some(step => step.type === 'key') && typeof tab?.pressKey !== 'function') throw new Error('Bound CUA pressKey required');
  if (planned.some(step => step.type === 'click') && typeof tab?.click !== 'function') throw new Error('Bound documented CUA click required');
  return { steps: planned, requestedDuration: budget(planned), inputProfile: profile,
    declarationAuthority: 'caller-declared live configuration; not verified by this tool' };
}

function validateHooks({ signal, beforeStep, afterStep }) {
  if (signal != null && typeof signal.aborted !== 'boolean') throw new Error('AbortSignal required');
  for (const [name, hook] of Object.entries({ beforeStep, afterStep })) {
    if (hook != null && typeof hook !== 'function') throw new Error(`${name} must be a function`);
  }
}
async function executePlan(tab, plan, { outputPath, label, signal, beforeStep, afterStep } = {}) {
  validateHooks({ signal, beforeStep, afterStep });
  if (outputPath != null && (typeof outputPath !== 'string' || !outputPath.trim())) throw new Error('outputPath must be nonempty');
  const tabId = String(tab.id);
  if (activeInputTabs.has(tabId)) throw new Error('An input trace is already active on this tab');
  activeInputTabs.add(tabId);
  try {
  const result = { schema_version: 1, label, label_authority: 'caller-declared intent, not an observed result', tab_id: String(tab.id),
    started_at: new Date().toISOString(), requested_duration_ms: plan.requestedDuration,
    timing_basis: 'CUA invocation/return only; cloud input delivery and effect unverified',
    input_profile: plan.inputProfile ?? null, input_profile_authority: plan.declarationAuthority ?? 'legacy caller-selected keyboard diagnostic',
    steps: [], status: 'running', input_effect_status: 'unverified', roundtrips: 0 };
  const sequenceStart = performance.now();
  let failure;
  const stop = reason => { result.status = 'stopped'; result.stop_reason = reason; };
  try {
    for (let index = 0; index < plan.steps.length; index++) {
      if (signal?.aborted) { stop(String(signal.reason?.message || signal.reason || 'Stop requested at action boundary')); break; }
      const step = plan.steps[index];
      if (beforeStep) {
        const guardStart = performance.now();
        const decision = await beforeStep({ index, step: structuredClone(step), trace: result });
        result.guard_elapsed_ms = (result.guard_elapsed_ms || 0) + Math.round(performance.now() - guardStart);
        if (decision !== true) { stop('before_step_not_confirmed'); break; }
      }
      // Stop can arrive while the guard was running. Never submit the next key.
      if (signal?.aborted) { stop(String(signal.reason?.message || signal.reason || 'Stop requested at action boundary')); break; }
      const start = performance.now();
      const entry = { ...structuredClone(step), index, started_at: new Date().toISOString(),
        start_offset_ms: Math.round(start - sequenceStart), status: 'submitted', input_key: step.inputKey ?? null };
      result.steps.push(entry);
      try {
        if (step.type === 'release') await new Promise(resolve => setTimeout(resolve, step.durationMs));
        else if (step.type === 'click') {
          result.roundtrips++;
          await tab.click({ ...step.click, ...(step.inputKey == null ? {} : { key: step.inputKey }), durationMs: step.durationMs });
        } else {
          result.roundtrips++;
          await tab.pressKey(null, step.inputKey, { durationMs: step.durationMs });
        }
        entry.status = 'returned';
      } catch (error) { entry.status = 'failed'; throw error; }
      finally {
        entry.ended_at = new Date().toISOString();
        entry.elapsed_ms = Math.round(performance.now() - start);
      }
      // Only a finite action's return boundary is cancellable here. A submitted
      // long CUA command is not interrupted or represented as cancelled.
      if (signal?.aborted) { stop(String(signal.reason?.message || signal.reason || 'Stop requested at action boundary')); break; }
      if (afterStep) {
        const guardStart = performance.now();
        const decision = await afterStep({ index, step: structuredClone(step), entry, trace: result });
        entry.after_step_elapsed_ms = Math.round(performance.now() - guardStart);
        if (decision !== true) { stop('after_step_not_confirmed'); break; }
      }
    }
    if (result.status === 'running') result.status = 'returned';
  } catch (error) { result.status = 'failed'; result.error = String(error.message || error); failure = error; }
  result.ended_at = new Date().toISOString();
  result.elapsed_ms = Math.round(performance.now() - sequenceStart);
  if (outputPath) {
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
  }
  if (failure) {
    const error = new Error(`Action trace failed: ${result.error}`, { cause: failure });
    error.trace = result;
    throw error;
  }
  return result;
  } finally { activeInputTabs.delete(tabId); }
}

export async function traceActionSequence(tab, steps, options = {}) {
  const plan = validateActionSequence(tab, steps, options);
  return executePlan(tab, plan, options);
}

// Preserve Space-based historical diagnostics; never silently remap to click.
export async function traceJumpSequence(tab, steps, options = {}) {
  if (!tab || typeof tab.pressKey !== 'function') throw new Error('Bound CUA tab required');
  const requestedDuration = validateJumpSequence(steps, options.label);
  const plan = { requestedDuration, steps: steps.map(step => step.key === 'release'
    ? { type: 'release', key: 'release', durationMs: step.durationMs, input_key: null }
    : { type: 'key', key: step.key, durationMs: step.durationMs, inputKey: step.key.replace('space', 'Space'), input_key: step.key.replace('space', 'Space') }) };
  return executePlan(tab, plan, options);
}
