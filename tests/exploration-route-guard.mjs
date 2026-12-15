import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRouteStep, assessPuzzlePlan } from '../scripts/exploration-route-guard.mjs';

const clone = x => structuredClone(x);
const base = {
  sessionId: 'offline-replay', pointId: 'C23', now: '2026-10-12T14:21:41.000Z', startedAt: '2026-10-12T14:20:00.000Z',
  budget: {maxAttempts: 3, maxElapsedMs: 240000, maxFrameAgeMs: 15000},
  observation: {sessionId: 'offline-replay', reviewed: true, stable: true, scene: 'world',
    capturedAt: '2026-10-12T14:21:40.183Z', evidence: ['after.jpg'], feedback: 'observed',
    anchor: 'ramp-base', floor: 'entrance-plane', space: 'office', orientationEpoch: 'north-1'},
  calibration: {sessionId: 'offline-replay', orientationEpoch: 'north-1', confirmed: true, evidence: ['short-move.jpg']},
  segment: {id: 'ramp', hypothesisId: 'central-green-ramp', from: 'ramp-base', to: 'upper-office',
    space: 'office', floor: 'entrance-plane', kind: 'plane_transition', endFloor: 'upper-plane', endSpace: 'office',
    entryLandmarks: ['green ramp', 'desk corner'], evidence: ['reference.jpg'],
    expectedExit: 'desk row with confirmed floor', returnAnchor: 'office-anchor', status: 'candidate'},
  attempts: [],
};
test('candidate route permits only a short probe; it never claims plane arrival', () => {
  const out = assessRouteStep(base);
  assert.equal(out.decision, 'short_probe_only'); assert.equal(out.input_sent, false);
});
test('C23 repeated no-motion cannot be cured by a longer hold or optimistic label', () => {
  const p = clone(base); p.attempts.push({segmentId: 'ramp', hypothesisId: 'central-green-ramp', outcome: 'no_progress', evidence: ['after.jpg']});
  p.segment.durationMs = 12000; p.observation.label = 'upper-plane-reached';
  assert.equal(assessRouteStep(p).decision, 'change_hypothesis');
});
test('renaming the same failed route is not new evidence', () => {
  const p = clone(base); p.attempts.push({segmentId:'ramp', hypothesisId:'old', outcome:'no_progress', evidence:['after.jpg']});
  p.segment.changedCondition = 'try longer'; p.segment.evidence = ['after.jpg'];
  assert.equal(assessRouteStep(p).decision, 'change_hypothesis');
  p.segment.changedCondition = 'new side entrance visible'; p.segment.evidence = ['new-side-door.jpg'];
  assert.equal(assessRouteStep(p).decision, 'short_probe_only');
});
test('C12 wrong floor and an unobserved endpoint cannot advance the route', () => {
  const p = clone(base); p.observation.floor = '3F'; p.segment.floor = '2F';
  assert.equal(assessRouteStep(p).decision, 'relocalize');
  p.segment.floor = '3F'; p.segment.from = 'upper-office';
  assert.equal(assessRouteStep(p).decision, 'relocalize');
});
test('camera/teleport epoch invalidates direction without discarding route reference', () => {
  const p = clone(base); p.observation.orientationEpoch = 'teleport-2';
  assert.equal(assessRouteStep(p).decision, 'calibrate');
});
test('menu, uncertain feedback, stale and future frames stop subsequent movement', () => {
  for (const edit of [p=>p.observation.scene='menu', p=>p.observation.feedback='unknown', p=>delete p.observation.feedback,
    p=>p.observation.capturedAt='2026-10-12T14:20:00Z', p=>p.observation.capturedAt='2026-10-12T15:00:00Z']) {
    const p = clone(base); edit(p); assert.equal(assessRouteStep(p).decision, 'observe');
  }
});
test('point budget remains exhausted across hypothesis changes; collected point is skipped', () => {
  const p = clone(base); p.now = '2026-10-12T14:24:00Z';
  assert.equal(assessRouteStep(p).decision, 'skip_for_now');
  p.collected = true; assert.equal(assessRouteStep(p).decision, 'skip_collected');
});
test('a verified route with current floor, anchor and direction can continue', () => {
  const p = clone(base); p.segment.status = 'verified';
  assert.equal(assessRouteStep(p).decision, 'ready_for_segment');
});
test('invalid budgets, timestamps and absent evidence are rejected', () => {
  for (const edit of [p=>p.budget.maxAttempts=NaN, p=>p.now='yesterday', p=>p.startedAt='2027-10-12T14:00:00Z',
    p=>p.attempts=[{segmentId:'ramp',hypothesisId:'a',outcome:'no_progress',evidence:[]}]]) {
    const p = clone(base); edit(p); assert.throws(()=>assessRouteStep(p));
  }
});
const dynamic = {
  kind:'dynamic', evidence:['start.jpg'], initialStateReviewed:true, exitMethod:'observed exit menu', rewardLocation:'end chest, not yet reached',
  start:'fixed', checkpoints:[{id:'fixed',stable:true},{id:'speaker-ring',stable:false},{id:'coin-ring',stable:false},{id:'upper-fixed',stable:true}],
  bindings:{jump:{verified:true,evidence:['left-click-jump.jpg']},dash:{verified:true,evidence:['right-click-dash.jpg']}},
  actions:[{from:'fixed',to:'speaker-ring',control:'jump',movingTarget:true,phaseEvidence:['phase-a.jpg','phase-b.jpg'],triggerCue:'near left apex'},
    {from:'speaker-ring',to:'coin-ring',control:'dash',movingTarget:true,phaseEvidence:['phase-c.jpg'],triggerCue:'rings overlap'},
    {from:'coin-ring',to:'upper-fixed',control:'jump',movingTarget:false}],
};
test('M15 missing intermediate moving ring is a route-model failure', () => {
  const p = clone(dynamic); p.actions.splice(1,1);
  assert.equal(assessPuzzlePlan(p).decision, 'model_required');
  assert.equal(assessPuzzlePlan(dynamic).decision, 'candidate_ready');
});
test('JUMP missing binding, phase or stable destination prevents a blind sequence', () => {
  let p = clone(dynamic); p.bindings.dash.verified = false; assert.equal(assessPuzzlePlan(p).decision,'verify_binding');
  p = clone(dynamic); delete p.actions[0].phaseEvidence; assert.equal(assessPuzzlePlan(p).decision,'observe_phase');
  p = clone(dynamic); p.actions.pop(); assert.equal(assessPuzzlePlan(p).decision,'replan');
  p = clone(dynamic); delete p.exitMethod; assert.equal(assessPuzzlePlan(p).decision,'model_required');
});
test('transition endpoint must name a floor and a space, not truthy placeholders', () => {
  const p = clone(base); p.segment.status = 'verified'; p.segment.endFloor = {unknown:true}; p.segment.endSpace = [];
  assert.equal(assessRouteStep(p).decision,'inspect_route');
});
test('every dynamic-plan step explicitly classifies motion; a trigger cue must be text', () => {
  const p = clone(dynamic); delete p.actions[0].movingTarget;
  assert.equal(assessPuzzlePlan(p).decision,'model_required');
  p.actions[0].movingTarget = true; p.actions[0].triggerCue = {};
  assert.equal(assessPuzzlePlan(p).decision,'observe_phase');
});
test('ROTATE needs wall-face connectivity and remaining rotations, not a screenshot name', () => {
  const p={kind:'rotate',evidence:['wall-back.jpg'],initialStateReviewed:true,exitMethod:'abandon dialog',rewardLocation:'beyond exit',
    remainingRotations:1,faces:['front','back','door'],currentFace:'back',goalFace:'door',
    transitions:[{id:'turn',from:'back',to:'front',action:'rotate',evidence:['front-back.jpg']},
      {id:'door',from:'front',to:'door',action:'walk',evidence:['door-connection.jpg']}],
    actions:[{transitionId:'turn'},{transitionId:'door'}]};
  assert.equal(assessPuzzlePlan(p).decision,'candidate_ready');
  p.actions[0].transitionId='guessed-Q'; assert.equal(assessPuzzlePlan(p).decision,'model_required');
  p.actions[0].transitionId='turn'; p.remainingRotations=0; assert.equal(assessPuzzlePlan(p).decision,'replan');
});
