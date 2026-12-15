// Offline decision support. All scene judgements are caller-reviewed evidence;
// this module never connects to a browser or sends input.
import { readFile, access, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const outcomes = new Set(['progress', 'no_progress', 'unknown', 'reset']);
function required(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} required`);
  return value;
}
function date(value, name) {
  required(value, name);
  if (!/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${name} must be an ISO timestamp with timezone`);
  }
  return Date.parse(value);
}
function positive(value, name) {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive`);
}
function evidence(value) { return Array.isArray(value) && value.length > 0 && value.every(x => typeof x === 'string' && x.trim()); }
const result = (decision, reasons) => ({
  schema_version: 1, decision, reasons, input_sent: false,
  basis: 'caller-reviewed observations; no automatic visual recognition',
  limitations: ['Permission to inspect a short route segment is not proof of arrival, puzzle success or reward.',
    'Evidence paths and timestamps do not prove cloud video freshness.'],
});

/** Evaluate the NEXT segment, never a macro through multiple unknown exits.
 * Timing/attempt bounds are chosen for this session, not universal game constants.
 */
export function assessRouteStep(plan) {
  const { sessionId, pointId, now, startedAt, budget, observation: obs, calibration, segment, attempts = [] } = plan ?? {};
  required(sessionId, 'sessionId'); required(pointId, 'pointId');
  const nowMs = date(now, 'now'), startMs = date(startedAt, 'startedAt');
  if (startMs > nowMs) throw new Error('startedAt is in the future');
  positive(budget?.maxElapsedMs, 'budget.maxElapsedMs');
  positive(budget?.maxAttempts, 'budget.maxAttempts');
  positive(budget?.maxFrameAgeMs, 'budget.maxFrameAgeMs');
  if (!Number.isInteger(budget.maxAttempts)) throw new Error('maxAttempts must be an integer');
  if (!Array.isArray(attempts)) throw new Error('attempts must be an array');
  for (const attempt of attempts) {
    required(attempt.segmentId, 'attempt.segmentId'); required(attempt.hypothesisId, 'attempt.hypothesisId');
    if (!outcomes.has(attempt.outcome)) throw new Error('Invalid attempt outcome');
    if (!evidence(attempt.evidence)) throw new Error('attempt.evidence required');
  }
  if (plan.collected === true) return result('skip_collected', ['reward_already_confirmed']);
  if (nowMs - startMs >= budget.maxElapsedMs || attempts.length >= budget.maxAttempts) {
    return result('skip_for_now', ['point_attempt_budget_exhausted']);
  }
  if (!obs || obs.sessionId !== sessionId || obs.reviewed !== true || !evidence(obs.evidence)) {
    return result('observe', ['current_session_reviewed_frame_required']);
  }
  const age = nowMs - date(obs.capturedAt, 'observation.capturedAt');
  if (age < 0 || age > budget.maxFrameAgeMs) return result('observe', ['frame_outside_session_freshness_budget']);
  if (!['world', 'puzzle'].includes(obs.scene) || obs.stable !== true) {
    return result('observe', ['world_or_puzzle_stable_frame_required_after_transition']);
  }
  if (obs.feedback !== 'observed') return result('observe', ['last_input_effect_not_yet_observed']);
  required(segment?.id, 'segment.id'); required(segment?.hypothesisId, 'segment.hypothesisId');
  required(segment?.from, 'segment.from'); required(segment?.to, 'segment.to');
  required(segment?.space, 'segment.space'); required(segment?.floor, 'segment.floor');
  if (obs.space !== segment.space || obs.floor !== segment.floor) {
    return result('relocalize', ['floor_or_gameplay_space_mismatch']);
  }
  if (obs.anchor !== segment.from) return result('relocalize', ['segment_start_anchor_not_confirmed']);
  // Camera turns, teleport, viewport changes, and floor/plane transitions must
  // increment the caller's orientation epoch before issuing another move.
  if (typeof obs.orientationEpoch !== 'string' || !obs.orientationEpoch
      || calibration?.sessionId !== sessionId || calibration?.orientationEpoch !== obs.orientationEpoch
      || calibration?.confirmed !== true || !evidence(calibration?.evidence)) {
    return result('calibrate', ['movement_direction_basis_missing_or_invalidated']);
  }
  const same = attempts.filter(x => x.segmentId === segment.id && x.hypothesisId === segment.hypothesisId);
  const last = same.at(-1);
  if (last && ['no_progress', 'reset'].includes(last.outcome)) {
    return result('change_hypothesis', ['same_failed_route_requires_new_entry_or_collision_evidence']);
  }
  if (last?.outcome === 'unknown') return result('observe', ['prior_attempt_has_no_observed_outcome']);
  const priorFailed = attempts.filter(x => x.segmentId === segment.id && ['no_progress', 'reset'].includes(x.outcome));
  if (priorFailed.length && !same.length) {
    const failedEvidence = new Set(priorFailed.flatMap(x => x.evidence));
    if (typeof segment.changedCondition !== 'string' || !segment.changedCondition.trim()
        || !evidence(segment.evidence) || !segment.evidence.some(x => !failedEvidence.has(x))) {
      return result('change_hypothesis', ['renaming_hypothesis_is_not_new_evidence']);
    }
  }
  if (!evidence(segment.evidence) || !evidence(segment.entryLandmarks)
      || typeof segment.expectedExit !== 'string' || !segment.expectedExit.trim()
      || typeof segment.returnAnchor !== 'string' || !segment.returnAnchor.trim()) {
    return result('inspect_route', ['entry_exit_and_return_evidence_required']);
  }
  if (!['walk', 'stairs', 'plane_transition', 'puzzle'].includes(segment.kind)) throw new Error('Invalid segment.kind');
  if (segment.kind !== 'walk'
      && ![segment.endFloor, segment.endSpace].every(x => typeof x === 'string' && x.trim())) {
    return result('inspect_route', ['transition_endpoint_identity_required']);
  }
  if (segment.status !== 'verified') return result('short_probe_only', ['candidate_connection_requires_observed_exit']);
  return result('ready_for_segment', ['verified_start_direction_and_connection']);
}

/** Check whether the caller has enough of a model to ATTEMPT a puzzle.
 * This deliberately does not invent ROTATE physics or solve moving platforms.
 */
export function assessPuzzlePlan(plan) {
  if (!['rotate', 'dynamic'].includes(plan?.kind)) throw new Error('Puzzle kind must be rotate or dynamic');
  if (!evidence(plan.evidence) || plan.initialStateReviewed !== true) return result('model_required', ['review_current_initial_state']);
  if (![plan.exitMethod, plan.rewardLocation].every(x => typeof x === 'string' && x.trim())) {
    return result('model_required', ['exit_and_reward_stage_required']);
  }
  if (!Array.isArray(plan.actions) || !plan.actions.length) return result('model_required', ['no_candidate_actions']);
  if (plan.kind === 'rotate') {
    if (!Array.isArray(plan.faces) || plan.faces.length < 2 || new Set(plan.faces).size !== plan.faces.length
        || !plan.faces.includes(plan.currentFace) || !plan.faces.includes(plan.goalFace)) {
      return result('model_required', ['identify_current_face_and_goal_face']);
    }
    if (!Number.isInteger(plan.remainingRotations) || plan.remainingRotations < 0) throw new Error('remainingRotations required');
    if (!Array.isArray(plan.transitions)) return result('model_required', ['face_connections_missing']);
    let face = plan.currentFace, rotations = 0;
    for (const action of plan.actions) {
      const edge = plan.transitions.find(x => x.id === action.transitionId && x.from === face);
      if (!edge || !plan.faces.includes(edge.to) || !evidence(edge.evidence)
          || !['rotate', 'walk', 'jump'].includes(edge.action)) return result('model_required', ['unknown_or_disconnected_face_transition']);
      if (edge.action === 'rotate') rotations++;
      if (edge.action === 'jump' && edge.landingConfirmed !== true) return result('model_required', ['landing_surface_not_identified']);
      face = edge.to;
    }
    if (rotations > plan.remainingRotations) return result('replan', ['rotation_budget_exceeded']);
    if (face !== plan.goalFace) return result('replan', ['candidate_does_not_reach_goal_face']);
  } else {
    if (!Array.isArray(plan.checkpoints) || plan.checkpoints.length < 2) return result('model_required', ['stable_start_and_landing_required']);
    const points = new Map(plan.checkpoints.map(x => [x.id, x]));
    if (points.size !== plan.checkpoints.length || [...points.keys()].some(x => !x)) throw new Error('Unique checkpoint IDs required');
    let current = plan.start;
    if (points.get(current)?.stable !== true) return result('observe', ['stable_start_not_confirmed']);
    for (const action of plan.actions) {
      if (action.from !== current || !points.has(action.to)) return result('model_required', ['missing_intermediate_platform']);
      if (typeof action.movingTarget !== 'boolean') return result('model_required', ['explicit_static_or_moving_target_required']);
      const binding = plan.bindings?.[action.control];
      if (binding?.verified !== true || !evidence(binding.evidence)) return result('verify_binding', ['jump_or_dash_binding_not_verified']);
      if (action.movingTarget === true && (!evidence(action.phaseEvidence)
          || typeof action.triggerCue !== 'string' || !action.triggerCue.trim())) {
        return result('observe_phase', ['moving_target_phase_and_trigger_missing']);
      }
      current = action.to;
    }
    if (points.get(current)?.stable !== true) return result('replan', ['sequence_must_end_at_stable_checkpoint']);
  }
  return result('candidate_ready', ['model_is_explicit_but_execution_and_reward_remain_unverified']);
}

// CLI checks the referenced local evidence exists; API callers should do the
// same. Image meaning is always reviewed by the sole operator, not this tool.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [mode, input, output] = process.argv.slice(2);
    if (!['route', 'puzzle'].includes(mode) || !input) throw new Error('Usage: node scripts/exploration-route-guard.mjs route|puzzle plan.json [decision.json]');
    const plan = JSON.parse(await readFile(input, 'utf8'));
    const evidencePaths = new Set();
    async function checkPaths(value, key = '') {
      if (key === 'evidence' || key === 'phaseEvidence') {
        if (!evidence(value)) throw new Error(`${key} must list local evidence files`);
        for (const path of value) {
          const fullPath = resolve(dirname(input), path);
          await access(fullPath);
          evidencePaths.add(fullPath.toLowerCase());
        }
      } else if (value && typeof value === 'object') {
        for (const [childKey, child] of Object.entries(value)) await checkPaths(child, childKey);
      }
    }
    await checkPaths(plan);
    const decision = mode === 'route' ? assessRouteStep(plan) : assessPuzzlePlan(plan);
    const content = JSON.stringify(decision, null, 2) + '\n';
    if (output) {
      if (resolve(output) === resolve(input)) throw new Error('Do not overwrite the input plan');
      if (evidencePaths.has(resolve(output).toLowerCase())) throw new Error('Do not overwrite an evidence file');
      await writeFile(output, content);
    }
    process.stdout.write(content);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
