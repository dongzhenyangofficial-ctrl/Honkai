#!/usr/bin/env node
'use strict';

// Offline, evidence-gated event projection. It never connects to a game/browser.
// Default is a preview. --apply requires --expect-plan from that preview.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {write: writeJson} = require('../src/atomic-json.cjs');

const TYPES = new Set(['current', 'point', 'claim', 'count', 'exit']);
const POINT_STATES = new Set(['pending', 'not_found', 'blocked', 'found_unclaimed', 'puzzle_pending', 'quest_state_unverified']);
const NAV_STATES = new Set(['unverified', 'approximate', 'arrived', 'blocked']);
const CATEGORY_REWARDS = {chests: 'basicChests', extra: 'extraChests', battle: 'battleTargets', dust: 'dust', reading: 'reading'};
const sha = value => crypto.createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
const clone = value => value === undefined ? null : structuredClone(value);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const required = (value, code) => { if (!value) throw new Error(code); };
const iso = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
const integer = value => Number.isInteger(value) && value >= 0;
const slash = value => value.replace(/\\/g, '/');

function within(root, relative, label) {
  required(typeof relative === 'string' && relative.length > 0 && !path.isAbsolute(relative), label + '_RELATIVE_PATH_REQUIRED');
  const full = path.resolve(root, relative), rel = path.relative(root, full);
  required(rel !== '' && !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel), label + '_OUTSIDE_WORKSPACE');
  return full;
}
function mapFile(root, mapId) {
  required(typeof mapId === 'string' && /^chest-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(mapId), 'MAP_ID_INVALID');
  return path.join(root, 'artifacts', mapId, 'progress.json');
}
function reviewedProof(root, item, event, kinds) {
  required(item && kinds.includes(item.kind), 'EVIDENCE_KIND_REQUIRED_' + kinds.join('_OR_'));
  required(item.reviewed === true && typeof item.reviewer === 'string' && item.reviewer.trim() && iso(item.reviewedAt), 'EVIDENCE_REVIEW_REQUIRED');
  required(iso(item.observedAt) && item.mapId === event.mapId && typeof item.description === 'string' && item.description.trim(), 'EVIDENCE_CONTEXT_REQUIRED');
  required(Date.parse(item.observedAt) <= Date.parse(event.at), 'EVIDENCE_AFTER_EVENT');
  required(Date.parse(item.reviewedAt) >= Date.parse(item.observedAt), 'EVIDENCE_REVIEW_BEFORE_OBSERVATION');
  const full = within(root, item.path, 'EVIDENCE');
  required(fs.existsSync(full) && fs.statSync(full).isFile(), 'EVIDENCE_FILE_MISSING: ' + item.path);
  required(/\.(png|jpg|jpeg|webp)$/i.test(full), 'EVIDENCE_IMAGE_REQUIRED');
  const bytes = fs.readFileSync(full);
  required(bytes.length > 0, 'EVIDENCE_EMPTY');
  if (event.type === 'claim') required(item.pointId === event.pointId, 'CLAIM_POINT_EVIDENCE_MISMATCH');
  return {...item, sha256: sha(bytes)};
}
function validateEvent(root, event) {
  required(event && typeof event.id === 'string' && event.id.trim() && iso(event.at) && TYPES.has(event.type), 'EVENT_INVALID');
  mapFile(root, event.mapId);
  const e = clone(event);
  if (e.type === 'claim') {
    required(typeof e.pointId === 'string' && e.pointId && Array.isArray(e.evidence) && e.evidence.length > 0, 'CLAIM_EVIDENCE_REQUIRED');
    e.evidence = e.evidence.map(item => reviewedProof(root, item, e, ['reward', 'map_count']));
    for (const proof of e.evidence.filter(item => item.kind === 'map_count')) {
      required(integer(proof.before) && integer(proof.after) && proof.after === proof.before + 1 && proof.attributableToPoint === true, 'CLAIM_COUNT_ATTRIBUTION_REQUIRED');
    }
    required(['basicChests', 'extraChests', 'battleTargets', 'dust', 'reading'].includes(e.rewardCategory), 'CLAIM_CATEGORY_REQUIRED');
  } else if (e.type === 'count') {
    required(integer(e.current) && integer(e.total) && e.current <= e.total, 'COUNT_INVALID');
    required(typeof e.scope === 'string' && e.scope.trim(), 'COUNT_SCOPE_REQUIRED');
    required(Array.isArray(e.evidence) && e.evidence.length > 0, 'COUNT_EVIDENCE_REQUIRED');
    e.evidence = e.evidence.map(item => reviewedProof(root, item, e, ['map_count']));
    required(e.evidence.some(proof => proof.current === e.current && proof.total === e.total), 'COUNT_PROOF_VALUE_MISMATCH');
  } else if (e.type === 'exit') {
    required(e.homeConfirmed === true && Array.isArray(e.evidence) && e.evidence.length > 0, 'EXIT_HOME_EVIDENCE_REQUIRED');
    e.evidence = e.evidence.map(item => reviewedProof(root, item, e, ['home']));
    required(e.naturalExhaustion === false || e.naturalExhaustion === null, 'NATURAL_EXHAUSTION_NOT_ESTABLISHED');
  } else if (e.type === 'point') {
    required(typeof e.pointId === 'string' && e.pointId && POINT_STATES.has(e.status) && NAV_STATES.has(e.navigationStatus), 'POINT_STATE_INVALID_USE_CLAIM_FOR_COLLECTION');
    required(typeof e.floorId === 'string' && e.floorId.trim(), 'POINT_FLOOR_REQUIRED');
    required(Array.isArray(e.evidence) && e.evidence.length > 0, 'POINT_EVIDENCE_REQUIRED');
    e.evidence = e.evidence.map(item => reviewedProof(root, item, e, ['world', 'map']));
    if (e.navigationStatus === 'arrived') required(e.positionVerified === true && Array.isArray(e.matchedLandmarks) && e.matchedLandmarks.length >= 2, 'ARRIVAL_LANDMARKS_REQUIRED');
  } else {
    required(typeof e.note === 'string' && e.note.trim(), 'CURRENT_NOTE_REQUIRED');
    required(['world', 'map', 'home', 'unknown'].includes(e.phase), 'CURRENT_PHASE_INVALID');
    required(Array.isArray(e.evidence) && e.evidence.length > 0, 'CURRENT_EVIDENCE_REQUIRED');
    e.evidence = e.evidence.map(item => reviewedProof(root, item, e, ['world', 'map', 'home']));
    if (e.phase !== 'unknown') required(e.evidence.some(proof => proof.kind === e.phase), 'CURRENT_PHASE_PROOF_REQUIRED');
  }
  return e;
}
function expandEvents(document) {
  required(document?.schemaVersion === 1 && typeof document.sessionId === 'string' && document.sessionId.trim() && Array.isArray(document.events) && document.events.length > 0, 'EVENT_DOCUMENT_INVALID');
  const events = document.events.flatMap(event => {
    if (!event.mapIds) return [event];
    required(event.type === 'exit' && !event.mapId && Array.isArray(event.mapIds) && event.mapIds.length > 0 && new Set(event.mapIds).size === event.mapIds.length, 'EXIT_MAP_IDS_INVALID');
    return event.mapIds.map(mapId => {
      const e = {...event, mapId, evidence: event.evidence?.map(proof => ({...proof, mapId}))};
      delete e.mapIds;
      return e;
    });
  });
  const keys = events.map(e => e.mapId + ':' + e.id);
  required(new Set(keys).size === keys.length, 'DUPLICATE_EVENT_ID_IN_DOCUMENT');
  return events;
}
function newLedger(event) {
  required(typeof event.mapName === 'string' && event.mapName.trim(), 'NEW_MAP_NAME_REQUIRED');
  return {version: 1, title: event.mapName + '探索记录', mapName: event.mapName, updatedAt: event.at,
    counts: {baseline: null, current: null, total: null, observedAt: null, scope: '尚无游戏统计凭据', notes: [], evidence: []},
    categories: {}, floors: [], points: [], puzzles: [], iterations: [], sources: [], summary: [], sessionHistory: []};
}
function relativeEvidence(root, ledgerFile, evidence) {
  return evidence.map(item => ({...item, path: slash(path.relative(path.dirname(ledgerFile), within(root, item.path, 'EVIDENCE'))), label: item.description}));
}
function archive(ledger, event, before, reason) {
  ledger.ledgerAudit ||= [];
  ledger.ledgerAudit.push({eventId: event.id, at: event.at, reason, before: clone(before)});
}
function startSession(ledger, sessionId, event) {
  if (ledger.session?.parentCloudSessionId === sessionId || ledger.session?.id === sessionId) return;
  if (ledger.session) {
    ledger.sessionHistory ||= [];
    ledger.sessionHistory.push(clone(ledger.session));
  }
  ledger.session = {id: sessionId + '-' + event.mapId.slice(6), parentCloudSessionId: sessionId, status: 'active', phase: 'unknown',
    startedAt: event.at, startedAtBasis: 'first recorded event, not exact cloud timer start', observedAt: event.at,
    baseline: ledger.counts?.current ?? null, newCollections: [], rewardStats: {basicChests: 0, extraChests: 0, battleTargets: 0, dust: 0, reading: 0},
    cloudSessionExited: null, cloudTimingState: 'unknown', objectiveComplete: false};
}
function summary(ledger, sessionId) {
  const c = ledger.counts, s = ledger.session;
  const rewards = s.rewardStats || {};
  const collected = ['basicChests', 'extraChests', 'battleTargets', 'dust', 'reading'].map(k => Number(rewards[k] || 0));
  ledger.summary = [
    `${ledger.mapName}：最后有凭据的地图统计 ${c.current ?? '?'}/${c.total ?? '?'}（${c.observedAt || '尚未观测'}）；只覆盖 ${c.scope}。`,
    `${sessionId} 本图新增：普通箱${collected[0]}、额外箱${collected[1]}、战斗目标${collected[2]}、尘灵${collected[3]}、阅读物${collected[4]}；历史领取不重计。`,
    s.cloudSessionExited === true ? `${s.observedAt} 已通过新首页画面核验退出计时；${s.naturalExhaustionVerified ? '自然耗尽已核验' : '不作为自然耗尽完成'}，剩余探索目标仍按各点状态核验。` : `当前记录状态：${s.phase}；退出计时 ${s.cloudSessionExited === false ? '尚未确认' : '未知'}。`,
  ];
  if (s.lastObservation) ledger.summary.push(s.lastObservation);
  if (ledger.sessionAccounting) ledger.summary.push(ledger.sessionAccounting.scopeNote);
}
function projectSessionCategories(ledger) {
  for (const [id, category] of Object.entries(ledger.categories || {})) {
    category.sessionCollected = ledger.session.rewardStats?.[CATEGORY_REWARDS[id]] || 0;
    category.sessionCollectedSessionId = ledger.session.parentCloudSessionId;
  }
}
function projectEvent(ledger, event, sessionId, root, file) {
  const previous = (ledger.ledgerEvents || []).find(item => item.sessionId === sessionId && item.event.id === event.id);
  const eventHash = sha(event);
  if (previous) { required(previous.sha256 === eventHash, 'EVENT_ID_CONTENT_CONFLICT: ' + event.id); return false; }
  const last = (ledger.ledgerEvents || []).at(-1);
  if (last) required(Date.parse(event.at) >= Date.parse(last.event.at), 'EVENT_OUT_OF_ORDER');
  const before = {summary: ledger.summary, session: ledger.session, categories: ledger.categories};
  if (event.type === 'count') before.counts = ledger.counts;
  if (event.type === 'point' || event.type === 'claim') before.point = ledger.points?.find(p => p.id === event.pointId) ?? null;
  archive(ledger, event, before, '结构化事件更新当前投影；原状态与失败记录保留');
  startSession(ledger, sessionId, event);
  const evidence = relativeEvidence(root, file, event.evidence), s = ledger.session;
  if (event.type === 'current') {
    s.phase = event.phase; s.status = event.phase === 'home' ? 'exited' : 'active';
    s.lastObservation = event.note;
    s.lastLocation = event.location || event.note;
    if (event.nextTargets) s.nextTargets = clone(event.nextTargets);
    s.cloudSessionExited = event.phase === 'home' ? true : (['world', 'map'].includes(event.phase) ? false : null);
    s.cloudTimingState = event.phase === 'home' ? 'exited' : (['world', 'map'].includes(event.phase) ? 'active' : 'unknown');
    s.cloudHomepageVerified = event.phase === 'home';
  } else if (event.type === 'count') {
    if (Object.hasOwn(event, 'before')) required(event.before === ledger.counts.current, 'COUNT_BASELINE_CONFLICT');
    if (ledger.counts.total !== null) required(ledger.counts.total === event.total, 'COUNT_SCOPE_TOTAL_CONFLICT');
    if (ledger.counts.current !== null) required(event.current >= ledger.counts.current, 'COUNT_DECREASE_REQUIRES_SEPARATE_REVIEW');
    ledger.counts = {...ledger.counts, baseline: ledger.counts.baseline ?? event.current, current: event.current, total: event.total,
      observedAt: event.at, latestReverified: true, scope: event.scope, notes: [event.note || '统计依据为已审阅的当前地图截图；不据总计指定历史点位身份。'],
      evidence: [...(ledger.counts.evidence || []), ...evidence]};
    if (s.baseline === null) s.baseline = event.current;
  } else if (event.type === 'point') {
    ledger.points ||= []; ledger.floors ||= [];
    let point = ledger.points.find(p => p.id === event.pointId);
    required(!point || !['collected', 'completed_by_user', 'previously_collected_confirmed', 'previously_collected_inferred'].includes(point.status), 'POINT_COMPLETION_REGRESSION_REJECTED');
    if (!ledger.floors.some(f => f.id === event.floorId)) ledger.floors.push({id: event.floorId, name: event.floorId, notes: [], referenceImages: []});
    if (!point) { point = {id: event.pointId, x: null, y: null, category: event.category || 'unknown', kind: '来源候选', sources: [], audit: [], evidence: []}; ledger.points.push(point); }
    Object.assign(point, {floorId: event.floorId, status: event.status, navigationStatus: event.navigationStatus,
      label: event.label || point.label || event.pointId, location: event.location ? [event.location] : point.location || [],
      nextCheck: event.nextCheck || [], notes: event.note ? [event.note] : point.notes || []});
    point.evidence.push(...evidence);
    point.audit ||= []; point.audit.push({at: event.at, result: event.status, notes: [event.note || event.location || event.status], evidence});
    if (event.source) point.sources.push(clone(event.source));
  } else if (event.type === 'claim') {
    const point = ledger.points?.find(p => p.id === event.pointId);
    required(point && point.navigationStatus === 'arrived', 'CLAIM_REQUIRES_KNOWN_ARRIVED_POINT');
    required(!['collected', 'completed_by_user', 'previously_collected_confirmed', 'previously_collected_inferred'].includes(point.status), 'CLAIM_ALREADY_COMPLETED');
    Object.assign(point, {status: 'collected', completion: {method: 'reviewed_reward_or_attributable_count', reportedAt: event.at, source: sessionId, notes: [event.note || '实际领取凭据已人工审阅；工具未进行图像识别。']}});
    point.evidence ||= []; point.evidence.push(...evidence);
    point.audit ||= []; point.audit.push({at: event.at, result: 'collected', notes: [event.note || '实际领取'], evidence});
    s.newCollections ||= []; s.newCollections.push(event.pointId);
    s.rewardStats ||= {}; s.rewardStats[event.rewardCategory] = (s.rewardStats[event.rewardCategory] || 0) + 1;
    // A reward confirms this point, not a map counter. Only a count event changes counts.
  } else {
    Object.assign(s, {status: 'exited', phase: 'home', observedAt: event.at, endedAt: event.at,
      endedAtBasis: 'last homepage screenshot time, not exact billing-stop time', cloudSessionExited: true, cloudTimingState: 'exited', cloudHomepageVerified: true,
      cloudSessionExitedBasis: 'reviewed fresh homepage screenshot', naturalExhaustionVerified: false, objectiveComplete: false,
      lastObservation: event.note || '本批已退出，未把退出当作全图完成。', inputOperator: null, nextTargets: []});
    if (s.controls) { s.controls.currentEntryWorldAccepted = false; s.controls.currentPointerLockState = 'released at reviewed homepage'; s.controls.nextBatchAcceptancePending = false; }
  }
  s.observedAt = event.at;
  s.evidence ||= []; s.evidence.push(...evidence);
  ledger.updatedAt = event.at;
  ledger.ledgerEvents ||= []; ledger.ledgerEvents.push({sessionId, sha256: eventHash, event});
  projectSessionCategories(ledger);
  summary(ledger, sessionId);
  return true;
}
function renderLedger(ledger) {
  const renderer = require('./exploration-tracker-render.cjs');
  renderer.normalize({}).statuses.found_unclaimed = {label: '已发现，尚未领取', color: '#79c8d6'};
  return renderer.render(ledger);
}
function buildPlan(root, document, options = {}) {
  root = path.resolve(root);
  const events = expandEvents(document).map(event => validateEvent(root, event));
  const ledgers = new Map();
  for (const event of events) {
    const file = mapFile(root, event.mapId);
    if (!ledgers.has(file)) {
      const old = fs.existsSync(file) ? fs.readFileSync(file) : null;
      ledgers.set(file, {file, old, ledger: old ? JSON.parse(old.toString('utf8').replace(/^\uFEFF/, '')) : newLedger(event), changed: false, events: []});
    }
    const item = ledgers.get(file);
    if (projectEvent(item.ledger, event, document.sessionId, root, file)) { item.changed = true; item.events.push(event.id); }
  }
  if (options.repairSession8) for (const item of ledgers.values()) if (item.changed) repairSession8(item.ledger, document.sessionId, root, item.file);
  const files = [];
  for (const item of ledgers.values()) {
    if (!item.changed) continue;
    files.push({file: item.file, beforeHash: item.old ? sha(item.old) : null, content: JSON.stringify(item.ledger, null, 2) + '\n', eventIds: item.events});
    if (options.render) {
      const file = path.join(path.dirname(item.file), 'tracker.html');
      const beforeHash = fs.existsSync(file) ? sha(fs.readFileSync(file)) : null;
      files.push({file, beforeHash, content: renderLedger(item.ledger), eventIds: item.events});
    }
  }
  if (options.extraFiles) for (const extra of options.extraFiles) {
    const file = within(root, extra.path, 'EXTRA');
    const old = fs.existsSync(file) ? fs.readFileSync(file) : null;
    const content = extra.content ?? JSON.stringify(extra.data, null, 2) + '\n';
    if (!old || old.toString('utf8') !== content) files.push({file, beforeHash: old ? sha(old) : null, content, eventIds: ['session8-batch-migration']});
  }
  const fingerprint = sha(files.map(file => ({path: slash(path.relative(root, file.file)), beforeHash: file.beforeHash, afterHash: sha(file.content)})));
  const evidenceFiles = [...new Map(events.flatMap(event => event.evidence.map(proof => [proof.path, {file: within(root, proof.path, 'EVIDENCE'), sha256: proof.sha256}]))).values()];
  return {root, sessionId: document.sessionId, files, evidenceFiles, fingerprint, preview: {mode: 'dry-run', sessionId: document.sessionId, planHash: fingerprint,
    files: files.map(file => ({path: slash(path.relative(root, file.file)), beforeHash: file.beforeHash, afterHash: sha(file.content), eventIds: file.eventIds})),
    maps: [...ledgers.values()].map(item => ({mapId: path.basename(path.dirname(item.file)), changed: item.changed, count: item.ledger.counts.current, total: item.ledger.counts.total,
      sessionClaims: item.ledger.session?.newCollections || [], phase: item.ledger.session?.phase}))}};
}
async function applyPlan(plan, expectedPlan) {
  required(expectedPlan === plan.fingerprint, 'PLAN_HASH_REQUIRED_OR_CHANGED');
  for (const evidence of plan.evidenceFiles) required(fs.existsSync(evidence.file) && sha(fs.readFileSync(evidence.file)) === evidence.sha256, 'EVIDENCE_CHANGED_AFTER_PREVIEW: ' + evidence.file);
  for (const file of plan.files) {
    const now = fs.existsSync(file.file) ? sha(fs.readFileSync(file.file)) : null;
    required(now === file.beforeHash, 'CONCURRENT_MODIFICATION: ' + file.file);
  }
  if (!plan.files.length) return {...plan.preview, mode: 'apply', backup: null};
  const backup = path.join(plan.root, 'artifacts', 'exploration-ledger-backups', new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomUUID());
  fs.mkdirSync(backup, {recursive: true});
  const manifest = [];
  for (const file of plan.files) {
    const relative = path.relative(plan.root, file.file);
    if (file.beforeHash !== null) { const target = path.join(backup, relative); fs.mkdirSync(path.dirname(target), {recursive: true}); fs.copyFileSync(file.file, target, fs.constants.COPYFILE_EXCL); }
    manifest.push({path: slash(relative), beforeHash: file.beforeHash, afterHash: sha(file.content)});
  }
  await writeJson(path.join(backup, 'manifest.json'), {planHash: plan.fingerprint, sessionId: plan.sessionId, files: manifest, status: 'backed_up_before_apply'});
  const written = [];
  try {
    for (const file of plan.files) {
      const now = fs.existsSync(file.file) ? sha(fs.readFileSync(file.file)) : null;
      required(now === file.beforeHash, 'CONCURRENT_MODIFICATION: ' + file.file);
      fs.mkdirSync(path.dirname(file.file), {recursive: true});
      const temp = file.file + '.' + crypto.randomUUID() + '.tmp';
      try { fs.writeFileSync(temp, file.content, {flag: 'wx'}); fs.renameSync(temp, file.file); } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
      written.push(slash(path.relative(plan.root, file.file)));
    }
  } catch (error) {
    await writeJson(path.join(backup, 'manifest.json'), {planHash: plan.fingerprint, sessionId: plan.sessionId, files: manifest, status: 'partial_apply', written, error: error.message});
    throw new Error(error.message + '; backups: ' + backup + '; already written: ' + written.join(','));
  }
  await writeJson(path.join(backup, 'manifest.json'), {planHash: plan.fingerprint, sessionId: plan.sessionId, files: manifest, status: 'applied', written});
  return {...plan.preview, mode: 'apply', backup: slash(backup)};
}

function repairSession8(ledger, sessionId, root, file) {
  // Historical records remain in ledgerAudit/sessionHistory/point.audit, not mixed
  // into a current-state sentence. This migration changes no collection result.
  const event = {id: 'session8-current-projection-repair', at: '2026-10-14T04:48:28.917Z'};
  archive(ledger, event, {countsNotes: ledger.counts.notes, countsScope: ledger.counts.scope, session: ledger.session, categories: ledger.categories, iterations: ledger.iterations, uiNotice: ledger.uiNotice}, '2026-10-15离线收敛：原叙述保留，当前态与历史分离');
  const latest = ledger.ledgerEvents.at(-1).event;
  const s = ledger.session;
  ledger.session = {id: s.id, parentCloudSessionId: sessionId, status: 'exited', phase: 'home', startedAt: s.startedAt,
    startedAtBasis: s.startedAtBasis, observedAt: event.at, endedAt: event.at,
    endedAtBasis: '最后新首页截图时刻，不是精确计费停止时刻', baseline: s.baseline, newCollections: [],
    rewardStats: {basicChests: 0, extraChests: 0, battleTargets: 0, dust: 0, reading: 0}, cloudSessionExited: true,
    cloudTimingState: 'exited', cloudHomepageVerified: true, cloudSessionExitedBasis: '第三批新首页截图已人工核验',
    naturalExhaustionVerified: false, objectiveComplete: false, inputOperator: null,
    lastObservation: 'session8第三批新增0；最后查寻宝工具未确认物品/无限使用说明，视口变化后输入被拒绝，随后已正常退出。',
    evidence: relativeEvidence(root, file, latest.evidence)};
  ledger.counts.notes = [`最后有凭据的地图计数为${ledger.counts.current}/${ledger.counts.total}，观测于${ledger.counts.observedAt}；session8不新增、不重新指派历史领取身份。`];
  if (ledger.mapName === '空声院') ledger.counts.scope = '游戏地图明确统计的宝箱2/2；E01/E02实收与总计对应，阅读物及额外类别独立';
  if (ledger.mapName.includes('奥赫玛')) ledger.counts.scope = '奥赫玛游戏地图总计20/39；分项与逐点历史身份未核，独立于其他地图统计';
  for (const category of Object.values(ledger.categories || {})) {
    category.notes = [`本次实收对应${sessionId}，不把历史跨轮累计误称本次；当前分类累计数与凭据保留，未在本次重新展开核验。历史推导与说明见ledgerAudit。`];
  }
  projectSessionCategories(ledger);
  ledger.iterations = (ledger.iterations || []).map(iteration => iteration.id?.includes('20261014-session8') ? {...iteration,
    status: 'exited_no_new_claims', resourceNotes: ['session8本图无新增；第三批最后已退出首页，不作为自然耗尽或目标完成。']} : iteration);
  ledger.sessionAccounting = {logicalSession: ledger.sessionAccounting?.logicalSession || '20261013-session6-to-20261014-session8',
    segments: [{sessionId: '20261013-session6', basicChests: 1, points: [{mapId: 'chest-pointer-tower', pointId: 'C19'}]},
      {sessionId: '20261013-session7', basicChests: 2, points: [{mapId: 'chest-empty-sound-court', pointId: 'E02'}, {mapId: 'chest-empty-sound-court', pointId: 'E01'}]},
      {sessionId: '20261014-session8', basicChests: 0, points: []}],
    scopeNote: '原逻辑会话普通箱实收：session6 C19共1，session7 E02/E01共2，session8共0；合计3是跨图会话汇总，不累加到本图计数。'};
  ledger.uiNotice = '此页为历史证据投影：最后session8已退出，本批新增0。当前摘要与历史审计分开；未确认点位、来源候选及历史失败均保留。';
  summary(ledger, sessionId);
}

function session8Migration(root) {
  const base = 'artifacts/exploration-20261014-session8/';
  const batch = read(path.join(root, base, 'batch-live-collection.json'));
  required(batch.result?.new_claims === 0 && batch.result?.exit_evidence?.includes('1791953308918-capture.png'), 'SESSION8_SOURCE_UNEXPECTED');
  const exit = read(path.join(root, base, '1791953307765-exit.json'));
  required(exit.result?.verified === true, 'SESSION8_EXIT_NOT_VERIFIED');
  const at = '2026-10-14T04:48:28.917Z';
  const proof = (mapId, kind, file, description, observedAt) => ({mapId, kind, path: base + file, description, observedAt,
    reviewed: true, reviewer: 'ledger-review / 2026-10-15 source-and-saved-frame audit; point conclusions remain historical assertions', reviewedAt: '2026-10-15T06:14:46.000Z'});
  const events = [];
  const maps = fs.readdirSync(path.join(root, 'artifacts')).filter(id => /^chest-/.test(id)).filter(id => {
    const file = path.join(root, 'artifacts', id, 'progress.json');
    return fs.existsSync(file) && read(file).session?.parentCloudSessionId === '20261014-session8';
  });
  const additions = [{mapId: 'chest-shenwu-treecourt', mapName: '辉痕圣林·神悟树庭', check: batch.map_checks[0]},
    {mapId: 'chest-dawncloud', mapName: '半神议院·黎明云崖', check: batch.map_checks[1]}];
  for (const {mapId, mapName, check} of additions) {
    maps.push(mapId);
    const [current, total] = check.count.split('/').map(Number);
    const first = mapId === 'chest-shenwu-treecourt' ? '1791950696471-capture.png' : check.points[0].evidence[0];
    const observedAt = new Date(Number(first.split('-')[0])).toISOString();
    events.push({id: 'session8-batch3-count-' + mapId, type: 'count', at: observedAt, mapId, mapName, current, total,
      scope: '该地图游戏总计；分项与既有领取身份未核', evidence: [{...proof(mapId, 'map_count', first, '第三批记录中的地图总计，当前迁移只引用其保存来源', observedAt), current, total}]});
    for (const point of check.points) {
      const observedAt = new Date(Number(point.evidence.at(-1).split('-')[0])).toISOString();
      // The batch's arrival assertion is preserved, but cannot be promoted without
      // two recorded matched landmarks. Keep those two cases conservatively approximate.
      const blocked = point.status.includes('受阻');
      events.push({id: 'session8-batch3-point-' + mapId + '-' + point.id, type: 'point', at: observedAt, mapId, pointId: point.id,
        floorId: mapId === 'chest-dawncloud' ? '1F' : point.location.startsWith('F3') ? '3F' : '2F',
        status: blocked ? 'blocked' : 'pending', navigationStatus: blocked ? 'blocked' : 'approximate', location: point.location,
        note: '原批次结论：' + point.status + '。原始记录完整保留；本次未重新与来源图逐地标对齐，故不新增到点或领取结论。',
        nextCheck: ['核对当前楼层、两个实体地标和实际入口，再确认到点与交互。'],
        evidence: point.evidence.map(file => proof(mapId, 'world', file, '第三批保存现场，目标结论见原始batch-live-collection.json', new Date(Number(file.split('-')[0])).toISOString()))});
    }
  }
  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const mapId of [...new Set(maps)].sort()) events.push({id: 'session8-batch3-final-home-current-projection-v2', type: 'exit', mapId, at, homeConfirmed: true,
    naturalExhaustion: false, note: '第三批新增0，最新新帧确认首页；旧session7失联退出未知不因本次退出而补证。',
    evidence: [proof(mapId, 'home', '1791953308918-capture.png', '12:48:28新截图：首页进入游戏按钮可见，播放器不存在；已人工查看', at)]});
  return {schemaVersion: 1, sessionId: '20261014-session8', events};
}
function help() {
  return `Offline exploration ledger synchronization\n\nPreview: node scripts/exploration-ledger-sync.cjs --events events.json --render\nApply:   node scripts/exploration-ledger-sync.cjs --events events.json --render --apply --expect-plan <preview.planHash>\nMigration: replace --events with --migrate-session8 (implies --render).\n\nDocument: {schemaVersion:1,sessionId,events:[{id,at,mapId,type,...}]}\nTypes: current(phase,note), point(pointId,floorId,status,navigationStatus), claim(pointId,rewardCategory), count(current,total,scope,before?), exit(homeConfirmed:true,naturalExhaustion:false,mapIds? instead of mapId).\nEvery event requires evidence [{kind,path,mapId,description,observedAt,reviewed:true,reviewer,reviewedAt}]. Paths are repository-relative existing images.\nPoint arrived requires positionVerified:true and >=2 matchedLandmarks. Claim requires an arrived point, reward/map_count evidence with pointId; count-proof claims additionally require before,after=before+1,attributableToPoint:true. A separate count event requires matching current,total in map_count proof.\nThe tool checks evidence files and explicit human attestations; it does not recognize images or infer rewards. New maps require mapName on the first event. Inputs never mark a point collected.\n`;
}
async function main(argv = process.argv.slice(2)) {
  const value = name => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1]; };
  if (argv.includes('--help')) { console.log(help()); return; }
  const root = path.resolve(value('--root') || path.join(__dirname, '..'));
  const migration = argv.includes('--migrate-session8');
  required(!(argv.includes('--dry-run') && argv.includes('--apply')), 'CHOOSE_DRY_RUN_OR_APPLY');
  required(migration !== Boolean(value('--events')), 'CHOOSE_EVENTS_OR_MIGRATION');
  const document = migration ? session8Migration(root) : read(path.resolve(value('--events')));
  const options = {render: migration || argv.includes('--render'), repairSession8: migration};
  if (migration) {
    options.extraFiles = [{path: 'artifacts/exploration-20261014-session8/ledger-events-migration.json', data: document}];
    const wrapper = "#!/usr/bin/env node\n'use strict';\nconst fs = require('node:fs');\nconst path = require('node:path');\nconst {render, normalize} = require('../../scripts/exploration-tracker-render.cjs');\nnormalize({}).statuses.found_unclaimed = {label:'已发现，尚未领取',color:'#79c8d6'};\nconst progress = JSON.parse(fs.readFileSync(path.join(__dirname,'progress.json'),'utf8'));\nfs.writeFileSync(path.join(__dirname,'tracker.html'),render(progress),'utf8');\nconsole.log(JSON.stringify({ok:true,points:progress.points.length,output:path.join(__dirname,'tracker.html')}));\n";
    for (const mapId of ['chest-shenwu-treecourt', 'chest-dawncloud']) options.extraFiles.push({path: 'artifacts/' + mapId + '/render-tracker.cjs', content: wrapper});
  }
  const plan = buildPlan(root, document, options);
  console.log(JSON.stringify(argv.includes('--apply') ? await applyPlan(plan, value('--expect-plan')) : plan.preview, null, 2));
}
if (require.main === module) main().catch(error => { console.error('LEDGER_SYNC_ERROR: ' + error.message); process.exitCode = 1; });
module.exports = {buildPlan, applyPlan, projectEvent, validateEvent, session8Migration, help};
