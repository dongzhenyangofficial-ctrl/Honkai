'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {buildPlan, applyPlan, validateEvent, session8Migration} = require('../scripts/exploration-ledger-sync.cjs');

const at = n => `2026-10-15T06:${String(n).padStart(2, '0')}:00.000Z`;
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'honkai-ledger-test-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.mkdirSync(path.join(root, 'artifacts/evidence'), {recursive: true});
  fs.writeFileSync(path.join(root, 'artifacts/evidence/frame.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9YGcYwAAAABJRU5ErkJggg==', 'base64'));
  return root;
}
const proof = (mapId, kind, minute, extra = {}) => ({mapId, kind, path: 'artifacts/evidence/frame.png', description: 'reviewed fixture observation',
  observedAt: at(minute), reviewed: true, reviewer: 'offline-test', reviewedAt: at(50), ...extra});
const event = (id, type, minute, extra = {}) => ({id, type, at: at(minute), mapId: 'chest-alpha', ...extra});
const current = (minute = 1, extra = {}) => event('current-' + minute, 'current', minute, {mapName: 'Alpha', phase: 'world', note: 'At the confirmed starting anchor', evidence: [proof('chest-alpha', 'world', minute)], ...extra});
const point = (minute = 2, extra = {}) => event('point-' + minute, 'point', minute, {pointId: 'C1', floorId: '1F', status: 'found_unclaimed', navigationStatus: 'arrived', positionVerified: true, matchedLandmarks: ['pillar', 'bench'], evidence: [proof('chest-alpha', 'world', minute)], ...extra});
const claim = (minute = 3, extra = {}) => event('claim-' + minute, 'claim', minute, {pointId: 'C1', rewardCategory: 'basicChests', evidence: [proof('chest-alpha', 'reward', minute, {pointId: 'C1'})], ...extra});
const count = (minute = 4, extra = {}) => event('count-' + minute, 'count', minute, {current: 1, total: 10, scope: 'map chest counter', evidence: [proof('chest-alpha', 'map_count', minute, {current: 1, total: 10})], ...extra});
const exit = (minute = 5, extra = {}) => event('exit-' + minute, 'exit', minute, {homeConfirmed: true, naturalExhaustion: false, evidence: [proof('chest-alpha', 'home', minute)], ...extra});
const doc = (events, sessionId = '20261015-test') => ({schemaVersion: 1, sessionId, events});
const readLedger = (root, mapId = 'chest-alpha') => JSON.parse(fs.readFileSync(path.join(root, 'artifacts', mapId, 'progress.json'), 'utf8'));
async function apply(root, document, options) { const plan = buildPlan(root, document, options); await applyPlan(plan, plan.fingerprint); return plan; }

test('default plan is read-only; apply backs up, projects receipt/count/home, and exact replay is byte-idempotent', async t => {
  const root = fixture(t), document = doc([current(), point(), claim(), count(), exit()]);
  const plan = buildPlan(root, document, {render: true});
  assert.equal(fs.existsSync(path.join(root, 'artifacts/chest-alpha/progress.json')), false);
  assert.equal(fs.existsSync(path.join(root, 'artifacts/exploration-ledger-backups')), false);
  await assert.rejects(applyPlan(plan, 'wrong-preview'), /PLAN_HASH/);
  const result = await applyPlan(plan, plan.fingerprint);
  assert.ok(result.backup);
  const ledger = readLedger(root), file = path.join(root, 'artifacts/chest-alpha/progress.json');
  assert.equal(ledger.points[0].status, 'collected'); assert.equal(ledger.counts.current, 1);
  assert.deepEqual(ledger.session.newCollections, ['C1']); assert.equal(ledger.session.rewardStats.basicChests, 1);
  assert.equal(ledger.session.phase, 'home'); assert.equal(ledger.session.cloudSessionExited, true);
  const before = fs.readFileSync(file);
  const replay = buildPlan(root, document, {render: true});
  assert.equal(replay.files.length, 0); await applyPlan(replay, replay.fingerprint);
  assert.deepEqual(fs.readFileSync(file), before);
  const html = fs.readFileSync(path.join(root, 'artifacts/chest-alpha/tracker.html'), 'utf8');
  assert.match(html, /已通过新首页画面核验退出计时/);
});

test('receipt does not infer map count; a separate count proof is required', async t => {
  const root = fixture(t);
  await apply(root, doc([current(), point(), claim()]));
  const ledger = readLedger(root);
  assert.equal(ledger.counts.current, null); assert.equal(ledger.session.rewardStats.basicChests, 1);
  assert.equal(ledger.points[0].status, 'collected');
});

test('history, unknown properties and failed point checks survive; new session totals reset without mixing maps', async t => {
  const root = fixture(t);
  await apply(root, doc([current(), point(2, {status: 'blocked', navigationStatus: 'blocked'}), point(3), claim(4), count(5), exit(6)], 'previous-session'));
  const file = path.join(root, 'artifacts/chest-alpha/progress.json');
  const original = readLedger(root); original.customUserNote = {doNotRemove: true}; fs.writeFileSync(file, JSON.stringify(original));
  const second = doc([current(10), current(11, {mapId: 'chest-beta', mapName: 'Beta', evidence: [proof('chest-beta', 'world', 11)]}),
    count(12, {mapId: 'chest-beta', current: 7, total: 7, evidence: [proof('chest-beta', 'map_count', 12, {current: 7, total: 7})]})]);
  const result = await apply(root, second);
  assert.equal(readLedger(root).counts.current, 1); assert.equal(readLedger(root, 'chest-beta').counts.current, 7);
  const ledger = readLedger(root);
  assert.equal(ledger.customUserNote.doNotRemove, true);
  assert.ok(ledger.points[0].audit.some(item => item.result === 'blocked'));
  assert.equal(ledger.session.rewardStats.basicChests, 0);
  assert.equal(ledger.sessionHistory[0].rewardStats.basicChests, 1);
  const backups = fs.readdirSync(path.join(root, 'artifacts/exploration-ledger-backups'));
  const latest = backups.find(name => fs.existsSync(path.join(root, 'artifacts/exploration-ledger-backups', name, 'artifacts/chest-alpha/progress.json')));
  assert.ok(latest); assert.ok(result.files.length > 0);
});

test('missing/unsafe/unreviewed/action-only or wrong-map evidence rejects without writes', t => {
  const root = fixture(t);
  for (const modify of [
    e => { delete e.evidence; }, e => { e.evidence = []; }, e => { e.evidence[0].kind = 'input_success'; },
    e => { e.evidence[0].reviewed = false; }, e => { delete e.evidence[0].reviewer; },
    e => { e.evidence[0].path = 'artifacts/missing.png'; }, e => { e.evidence[0].path = '../outside.png'; },
    e => { e.evidence[0].mapId = 'chest-beta'; }, e => { e.evidence[0].pointId = 'C2'; },
    e => { e.evidence[0].observedAt = at(49); }, e => { e.evidence[0].reviewedAt = at(1); },
  ]) {
    const candidate = claim(); modify(candidate);
    assert.throws(() => buildPlan(root, doc([current(), point(), candidate])));
  }
  assert.equal(fs.existsSync(path.join(root, 'artifacts/chest-alpha/progress.json')), false);
});

test('point events cannot mark collected, fabricate arrival, regress a receipt or claim an unknown point', async t => {
  const root = fixture(t);
  assert.throws(() => buildPlan(root, doc([current(), point(2, {status: 'collected'})])), /POINT_STATE_INVALID/);
  assert.throws(() => buildPlan(root, doc([current(), point(2, {matchedLandmarks: ['only one']})])), /ARRIVAL_LANDMARKS/);
  assert.throws(() => buildPlan(root, doc([current(), claim()])), /KNOWN_ARRIVED_POINT/);
  await apply(root, doc([current(), point(), claim()]));
  assert.throws(() => buildPlan(root, doc([point(10, {status: 'pending', navigationStatus: 'unverified'})])), /COMPLETION_REGRESSION/);
  assert.throws(() => buildPlan(root, doc([claim(10)])), /ALREADY_COMPLETED/);
});

test('count-only receipt needs a +1 change explicitly attributed to this point', t => {
  const root = fixture(t);
  for (const extra of [{}, {before: 0, after: 2, attributableToPoint: true}, {before: 0, after: 1, attributableToPoint: false}]) {
    assert.throws(() => validateEvent(root, claim(3, {evidence: [proof('chest-alpha', 'map_count', 3, {pointId: 'C1', ...extra})]})), /ATTRIBUTION/);
  }
  assert.doesNotThrow(() => validateEvent(root, claim(3, {evidence: [proof('chest-alpha', 'map_count', 3, {pointId: 'C1', before: 0, after: 1, attributableToPoint: true})]})));
});

test('counter scope/baseline mismatch and decrement reject instead of overwriting evidence', async t => {
  const root = fixture(t); await apply(root, doc([current(), count()]));
  for (const candidate of [count(10, {before: 0}), count(10, {total: 20, evidence: [proof('chest-alpha', 'map_count', 10, {current: 1, total: 20})]}),
    count(10, {current: 0, evidence: [proof('chest-alpha', 'map_count', 10, {current: 0, total: 10})]}), count(10, {current: 2})]) {
    assert.throws(() => buildPlan(root, doc([candidate])), /COUNT_/);
  }
  assert.equal(readLedger(root).counts.current, 1);
});

test('same ID with changed content or changed evidence bytes rejects; ordering and duplicate IDs reject', async t => {
  const root = fixture(t); await apply(root, doc([current()]));
  assert.throws(() => buildPlan(root, doc([current(1, {note: 'changed'})])), /EVENT_ID_CONTENT_CONFLICT/);
  assert.throws(() => buildPlan(root, doc([current(0)])), /OUT_OF_ORDER/);
  assert.throws(() => buildPlan(root, doc([current(2), current(2)])), /DUPLICATE_EVENT_ID/);
  fs.appendFileSync(path.join(root, 'artifacts/evidence/frame.png'), 'changed');
  assert.throws(() => buildPlan(root, doc([current()])), /EVENT_ID_CONTENT_CONFLICT/);
});

test('explicit multi-map exit updates each touched map without copying counts or claims', async t => {
  const root = fixture(t);
  await apply(root, doc([current(), point(), claim(), current(4, {mapId: 'chest-beta', mapName: 'Beta', evidence: [proof('chest-beta', 'world', 4)]})]));
  const e = exit(6); delete e.mapId; e.mapIds = ['chest-alpha', 'chest-beta'];
  await apply(root, doc([e]));
  assert.equal(readLedger(root).session.cloudSessionExited, true); assert.equal(readLedger(root, 'chest-beta').session.cloudSessionExited, true);
  assert.equal(readLedger(root).session.rewardStats.basicChests, 1); assert.equal(readLedger(root, 'chest-beta').session.rewardStats.basicChests, 0);
});

test('preview detects concurrent changes and refuses before any mutation', async t => {
  const root = fixture(t); await apply(root, doc([current()]));
  const plan = buildPlan(root, doc([point()]));
  const file = path.join(root, 'artifacts/chest-alpha/progress.json');
  fs.appendFileSync(file, '\n');
  await assert.rejects(applyPlan(plan, plan.fingerprint), /CONCURRENT_MODIFICATION/);
  assert.equal(readLedger(root).points.length, 0);
});

test('changed evidence after preview refuses before any mutation', async t => {
  const root = fixture(t), plan = buildPlan(root, doc([current(), point(), claim()]));
  fs.appendFileSync(path.join(root,'artifacts/evidence/frame.png'),'changed after preview');
  await assert.rejects(applyPlan(plan,plan.fingerprint),/EVIDENCE_CHANGED_AFTER_PREVIEW/);
  assert.equal(fs.existsSync(path.join(root,'artifacts/chest-alpha')),false);
});

test('failed later event is all-or-nothing in planning, and dry-run never creates a map', t => {
  const root = fixture(t);
  assert.throws(() => buildPlan(root, doc([current(), point(), claim(3, {evidence: []})])), /CLAIM_EVIDENCE_REQUIRED/);
  assert.equal(fs.existsSync(path.join(root, 'artifacts/chest-alpha')), false);
});

test('session8 migration archives contradictory current prose, preserves old unknown exits and replays unchanged', async t => {
  const root = fixture(t), base = path.join(root, 'artifacts/exploration-20261014-session8');
  fs.mkdirSync(base, {recursive: true});
  const batch = {map_checks: [{count: '5/25', points: [{id:'C2', location:'F3 route', status:'路线受阻/目标未确认', evidence:['1791950740789-capture.png','1791950918273-capture.png']},
    {id:'C8', location:'F2 route', status:'准确到点但未发现', evidence:['1791951083113-capture.png','1791951187042-capture.png']}]},
    {count:'0/16', points:[{id:'C1',location:'entrance stairs',status:'位置未确认',evidence:['1791952042023-capture.png','1791952177715-capture.png']}]}],
    result:{new_claims:0,exit_evidence:['1791953308918-capture.png']}};
  fs.writeFileSync(path.join(base,'batch-live-collection.json'),JSON.stringify(batch));
  fs.writeFileSync(path.join(base,'1791953307765-exit.json'),JSON.stringify({result:{verified:true}}));
  const frames = ['1791950696471-capture.png','1791953308918-capture.png', ...batch.map_checks.flatMap(c=>c.points.flatMap(p=>p.evidence))];
  for(const frame of frames)fs.copyFileSync(path.join(root,'artifacts/evidence/frame.png'),path.join(base,frame));
  const old = {version:1,mapName:'空声院',title:'Old',counts:{baseline:0,current:2,total:2,observedAt:'2026-10-13T14:15:55.613Z',scope:'0/2待核',notes:['old notes'],evidence:[]},
    floors:[],points:[],puzzles:[],categories:{chests:{current:2,total:2,sessionCollected:2,notes:['historical two receipts']}},iterations:[],summary:['next batch preparing'],sessionHistory:[{id:'session7',cloudSessionExited:null}],
    session:{id:'20261014-session8-empty-sound-court',parentCloudSessionId:'20261014-session8',phase:'home_preparing_next_batch',newCollections:[],rewardStats:{basicChests:0}}};
  fs.mkdirSync(path.join(root,'artifacts/chest-empty-sound-court'));fs.writeFileSync(path.join(root,'artifacts/chest-empty-sound-court/progress.json'),JSON.stringify(old));
  const document=session8Migration(root);
  await apply(root,document,{render:true,repairSession8:true});
  const ledger=readLedger(root,'chest-empty-sound-court');
  assert.match(ledger.counts.scope,/2\/2/);assert.equal(ledger.session.phase,'home');
  assert.equal(ledger.sessionHistory[0].cloudSessionExited,null);
  assert.equal(ledger.categories.chests.sessionCollected,0);assert.equal(ledger.categories.chests.current,2);
  assert.ok(ledger.ledgerAudit.some(entry=>entry.before?.categories?.chests?.sessionCollected===2));
  assert.ok(ledger.ledgerAudit.some(entry=>entry.before?.summary?.includes('next batch preparing')));
  assert.ok(ledger.ledgerAudit.some(entry=>entry.before?.countsScope==='0/2待核'));
  assert.equal(ledger.sessionAccounting.segments[0].basicChests,1);assert.equal(ledger.sessionAccounting.segments[1].basicChests,2);assert.equal(ledger.sessionAccounting.segments[2].basicChests,0);
  assert.equal(readLedger(root,'chest-shenwu-treecourt').points.find(p=>p.id==='C8').navigationStatus,'approximate');
  assert.deepEqual(session8Migration(root),document);
  assert.equal(buildPlan(root,session8Migration(root),{render:true,repairSession8:true}).files.length,0);
});
