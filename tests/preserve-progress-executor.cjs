'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const clone = value => JSON.parse(JSON.stringify(value));
const size = {width: 1440, height: 709};
const {contracts} = require('../src/preserve-progress.cjs');
const {signature} = require('../src/relic-recovery.cjs');
const originalAssess = require('../src/frame-quality.cjs').assess;

function frame(labels, extra = {}) {
  return {
    epoch: 'preserved-exit-test', id: 'previous-safe-frame',
    observedAt: Date.now(), capturedAt: Date.now(), size: {...size},
    screens: [{name: 'other_menu'}], viewportStable: true,
    quality: {usable: true},
    targets: labels.map((label, i) => ({label, source: 'ocr', x: 200 + i * 120, y: 300})),
    ...extra
  };
}
const confirmation = () => frame(['第一位面', '暂时离开后将保存当前进度', '确认', '取消']);
const menu = () => frame(['第一位面', '暂时离开', '任务']);

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'honkai-preserved-exit-'));
  const adapterDirectory = path.join(root, 'fake-adapter');
  await fs.mkdir(adapterDirectory);
  // Image processing is stubbed; the real executor still copies its input and
  // writes its observations/actions, all beneath this disposable data root.
  await fs.writeFile(path.join(adapterDirectory, 'latest.png'), 'fake OCR fixture');
  const originals = new Map();
  function mock(name, exports) {
    const id = require.resolve('../src/' + name);
    if (!originals.has(id)) originals.set(id, require.cache[id]);
    require.cache[id] = {id, filename: id, loaded: true, exports, children: []};
  }
  const taskId = require.resolve('../src/relic-task.cjs');
  originals.set(taskId, require.cache[taskId]);
  delete require.cache[taskId];
  const recoveryCalls = [];
  try {
    mock('data-root.cjs', root);
    mock('dev-reload.cjs', () => {});
    mock('saved-phone.cjs', {apply() {}});
    mock('live-relic-settings.cjs', {read: async () => ({})});
    mock('daily-clock.cjs', {observe: async () => {}, check: require('../src/daily-clock.cjs').check});
    mock('runner-lifecycle.cjs', {allowed: async () => {}});
    mock('ocr-client.cjs', {OcrClient: class {async read() {return {};} close() {}}});
    // A capture-quality failure has no representation in the OCR signature.
    // Inject that independent sensor result while retaining the real assessor
    // for the normal and viewport-instability fixtures.
    mock('frame-quality.cjs', {assess: o => o.injectedQuality || originalAssess(o)});
    mock('daily-recovery.cjs', {run: async ({stage, execute}) => {
      const result = await execute();
      recoveryCalls.push({stage, result});
      return result;
    }});
    const {handle} = require(taskId);

    function adapterFor(previous, observations, sizes = []) {
      const events = [];
      let reads = 0, viewportReads = 0;
      const adapter = {
        epoch: previous.epoch, latest: clone(previous), directory: adapterDirectory,
        async observe() {
          assert.ok(reads < observations.length, 'unexpected extra observation');
          const observation = clone(observations[reads++]);
          observation.id = 'fresh-frame-' + reads;
          observation.observedAt = Date.now();
          observation.capturedAt = Date.now() - (observation.captureAgeMs || 0);
          adapter.latest = observation;
          return observation;
        },
        async wait() {},
        page: {
          async evaluate(fn) {
            if (String(fn).includes('innerWidth')) return {...(sizes[viewportReads++] || size)};
            return {focused: true, visibility: 'visible', pointerLocked: false};
          },
          mouse: {
            async move(x, y) {events.push({type: 'move', x, y});},
            async down() {events.push({type: 'down'});},
            async up() {events.push({type: 'up'});}
          },
          keyboard: {
            async down(key) {events.push({type: 'keyDown', key});},
            async up(key) {events.push({type: 'keyUp', key});}
          }
        }
      };
      return {adapter, events, reads: () => reads};
    }
    const inputFor = (o, intent = 'confirm_preserved_exit') => ({
      ...contracts(o, {stage: 'login'})[intent].command,
      observationId: o.id, reason: 'test-preserved-progress-exit'
    });
    let verified = 0;
    async function rejectFresh(name, fresh, sameSignature = false, sizes) {
      const previous = confirmation();
      assert.ok(contracts(previous, {stage: 'login'}).confirm_preserved_exit, name);
      if (sameSignature) assert.equal(signature(previous), signature(fresh), name + ': identical OCR signature');
      const mockAdapter = adapterFor(previous, [fresh], sizes);
      await assert.rejects(handle(mockAdapter.adapter, inputFor(previous)), /PRESERVED_EXIT_PRECONDITION_CHANGED|VIEWPORT_CHANGED/, name);
      assert.equal(mockAdapter.reads(), 1, name + ': forces a fresh capture');
      assert.deepEqual(mockAdapter.events, [], name + ': no input');
      verified++;
    }

    await rejectFresh('preservation explanation disappeared', frame(['第一位面', '暂时离开，是否确认', '确认', '取消']));
    await rejectFresh('resource warning appeared', frame(['第一位面', '暂时离开后将保存当前进度', '确认', '取消', '消耗星琼']));
    const sourceChanged = confirmation();
    sourceChanged.targets[1].source = 'unknown';
    await rejectFresh('preservation text no longer trusted OCR', sourceChanged, true);
    await rejectFresh('quality unusable with identical OCR', confirmationWith({injectedQuality: {usable: false}}), true);
    await rejectFresh('viewport unstable with identical OCR', confirmationWith({viewportStable: false}), true);
    // The capture can look stable while the live viewport changes immediately
    // afterwards. The executor must compare the live dimensions again.
    await rejectFresh('live viewport changed after capture', confirmation(), true, [size, {...size, width: size.width + 1}]);

    for (const [intent, previous, captureAgeMs] of [
      ['confirm_preserved_exit', confirmation(), 0],
      ['leave_preserving_progress', menu(), 0],
      ['confirm_preserved_exit', confirmation(), 5000],
      ['leave_preserving_progress', menu(), 5000]
    ]) {
      const fresh = clone(previous);
      // OCR may finish after needsFresh's normal 2-second reuse threshold.
      // A preserving intent must execute against the exact frame whose whole
      // contract was rebuilt, without a second unchecked pre-click capture.
      fresh.captureAgeMs = captureAgeMs;
      fresh.targets.forEach(t => {t.x += 17; t.y += 9;});
      const after = frame(['探索', '任务', '手机'], {screens: [{name: 'world'}]});
      const mockAdapter = adapterFor(previous, [fresh, after]);
      const result = await handle(mockAdapter.adapter, inputFor(previous, intent));
      assert.equal(mockAdapter.reads(), 2, intent + ': fresh precondition and post-action captures');
      const button = fresh.targets.find(t => t.label === inputFor(previous, intent).label);
      assert.deepEqual(mockAdapter.events, [{type: 'move', x: button.x, y: button.y}, {type: 'down'}, {type: 'up'}], intent + ': uses fresh button coordinates');
      assert.equal(result.screens[0].name, 'world');
      verified++;
    }

    for (const previous of [menu(), confirmation()]) {
      // This is also a generic other_menu/任务 frame: the old cleanup branch
      // would issue Escape. The preserving contract must take priority.
      const mockAdapter = adapterFor(previous, []);
      mockAdapter.adapter.nextTaskObservation = clone(previous);
      const result = await handle(mockAdapter.adapter, {action: 'ensure_scene'});
      assert.equal(result.recoveryReason, 'preserve_progress_exit');
      assert.equal(result.ready, false);
      assert.equal(recoveryCalls.at(-1).stage, 'login');
      assert.equal(recoveryCalls.at(-1).result, result);
      assert.deepEqual(mockAdapter.events, [], 'ensure_scene hands menu to recovery without generic Escape');
      assert.equal(mockAdapter.reads(), 0);
      verified++;
    }
    console.log('PASS preserve-progress executor: ' + verified + ' isolated real-handle cases; fresh semantic/quality/viewport checks, safe clicks, recovery handoff without Escape');
    // The same real executor must recheck an uncertain challenge start before
    // Escape; a late battle/notice must never receive that recovery input.
    const team = () => frame(['队伍', '开始挑战']);
    for (const fresh of [frame(['1/12'], {screens: [{name:'battle'}]}),
      frame(['队伍','开始挑战'], {screens: [{name:'notice'}]}),
      {...team(), injectedQuality:{usable:false}}]) {
      const previous=team(), mockAdapter=adapterFor(previous,[fresh]);
      await assert.rejects(handle(mockAdapter.adapter,{action:'key',key:'Escape',intent:'recheck_start',
        requiredLabels:['队伍','开始挑战'],observationId:previous.id,reason:'test-start-reconciliation'}),/ACTION_PRECONDITION_CHANGED/);
      assert.equal(mockAdapter.reads(),1);assert.deepEqual(mockAdapter.events,[]);
    }
    const previous=team(), mockAdapter=adapterFor(previous,[team(),frame(['副本'],{screens:[{name:'details'}]})]);
    await handle(mockAdapter.adapter,{action:'key',key:'Escape',intent:'recheck_start',
      requiredLabels:['队伍','开始挑战'],observationId:previous.id,reason:'test-start-reconciliation'});
    assert.equal(mockAdapter.reads(),2);
    assert.deepEqual(mockAdapter.events,[{type:'keyDown',key:'Escape'},{type:'keyUp',key:'Escape'}]);
    console.log('PASS start reconciliation executor: fresh team required; late battle, notice and unusable frame receive no input');
    // F4 is a toggle: a late guide frame must receive no second F4.
    const world=()=>frame(['探索'],{screens:[{name:'world'}]});
    const openGuide=o=>({action:'key',key:'F4',intent:'open_guide',requireScreen:'world',observationId:o.id,reason:'test-guide-latency'});
    for(const fresh of [frame(['星际和平指南','每日实训']),frame(['星际和平指南','生存索引']),
      frame(['公告'],{screens:[{name:'notice'}]}),{...world(),injectedQuality:{usable:false}}]){
      const prior=world(),mock=adapterFor(prior,[fresh]);
      await assert.rejects(handle(mock.adapter,openGuide(prior)),/ACTION_PRECONDITION_CHANGED/);
      assert.equal(mock.reads(),1);assert.deepEqual(mock.events,[]);
    }
    const prior=world(),worldAdapter=adapterFor(prior,[world(),frame(['星际和平指南','每日实训'])]);
    await handle(worldAdapter.adapter,openGuide(prior));
    assert.equal(worldAdapter.reads(),2);assert.deepEqual(worldAdapter.events,[{type:'keyDown',key:'F4'},{type:'keyUp',key:'F4'}]);
    console.log('PASS guide toggle executor: fresh world required; late guide, notice and unusable frame receive no F4');

    const badge = frame(['列车补给', '点击领取今日补给'], {screens:[{name:'monthly'}], size:{width:1440,height:900}});
    Object.assign(badge.targets[1], {x:720.5,y:748});
    const revealed = {...badge,targets:[...badge.targets,{label:'90',source:'ocr',x:720,y:496.5},{label:'星琼',source:'ocr',x:720,y:522}]};
    const advancing = adapterFor(badge,[revealed],[badge.size]);
    advancing.adapter.nextTaskObservation = clone(badge);
    const pending = await handle(advancing.adapter,{action:'ensure_scene'});
    assert.equal(pending.monthlyPending,true);
    assert.equal(advancing.reads(),1);
    assert.deepEqual(advancing.events,[],'a newly revealed reward must not receive the badge click');

    const movedCue = clone(revealed);
    movedCue.targets[1].y = 752;
    const confirming = adapterFor(revealed,[movedCue,{...world(),size:revealed.size}],[revealed.size,revealed.size]);
    confirming.adapter.nextTaskObservation = clone(revealed);
    await handle(confirming.adapter,{action:'ensure_scene'});
    assert.equal(confirming.reads(),2);
    assert.deepEqual(confirming.events,[{type:'move',x:720.5,y:752},{type:'down'},{type:'up'}]);
    assert.equal((await handle(confirming.adapter,{action:'ensure_scene'})).ready,true);
    console.log('PASS monthly executor: rejects stale badge action, clicks the fresh reward cue, then verifies world');

    const expired=adapterFor(prior,[]);
    expired.adapter.dailyDeadline=Date.now();
    await assert.rejects(handle(expired.adapter,{action:'activity_tick'}),/DAILY_20_MINUTE_TIMEOUT/);
    assert.equal(expired.reads(),0);
    const expiring=adapterFor(prior,[world()]);
    const evaluate=expiring.adapter.page.evaluate;
    expiring.adapter.page.evaluate=async fn=>{
      const result=await evaluate(fn);
      if(expiring.reads()>0)expiring.adapter.dailyDeadline=Date.now();
      return result;
    };
    await assert.rejects(handle(expiring.adapter,openGuide(prior)),/DAILY_20_MINUTE_TIMEOUT/);
    assert.equal(expiring.reads(),1);assert.deepEqual(expiring.events,[]);
    console.log('PASS daily deadline executor: no new tick or input after expiry, including expiry during fresh preflight');
  } finally {
    for (const [id, original] of originals) {
      if (original) require.cache[id] = original;
      else delete require.cache[id];
    }
    await fs.rm(root, {recursive: true, force: true});
  }
})().catch(error => {console.error(error); process.exitCode = 1;});

function confirmationWith(extra) {return {...confirmation(), ...extra};}
