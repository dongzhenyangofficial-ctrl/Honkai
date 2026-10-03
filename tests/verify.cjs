const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Workflow, newContext, enabledActions, recognize } = require('../src/workflow.cjs');
const { Simulator } = require('../src/simulator.cjs');
const { classify } = require('../src/screen.cjs');

const results = [];
async function test(name, fn) {
  try { const details = await fn(); results.push({ name, passed: true, ...details }); }
  catch (error) { results.push({ name, passed: false, error: error.stack }); console.error(name, error.message); }
}
async function run(options = {}, goal = 'enter_scene', config = {}, agent) {
  const adapter = new Simulator(options), events = [];
  const ctx = newContext(goal, { cost: options.cost, epoch: adapter.epoch });
  const engine = new Workflow({ adapter, context: ctx, agent, event: async e => events.push(e), config: { pollMs: 1000, maxAgentCalls: 0, ...config } });
  return { ctx: await engine.run(), adapter, events };
}
const done = value => assert.equal(value.ctx.status, 'completed', value.ctx.error);

(async () => {
  for (let seed = 1; seed <= 200; seed++) await test(`stamina-seed-${seed}`, async () => {
    const stamina = (seed * 37) % 121, cost = [10, 20, 30][seed % 3];
    const value = await run({ stamina, cost, screen: 'world', delay: seed % 5,
      battleDelay: seed % 7, flickerEvery: seed % 4 === 0 ? 9 : 0 }, 'drain_stamina');
    done(value);
    assert.equal(value.ctx.agentCalls, 0);
    assert.equal(value.adapter.starts, Math.floor(stamina / cost));
    assert.equal(value.ctx.completedBattleIds.length, value.adapter.starts);
    assert.equal(value.ctx.consumed, Math.floor(stamina / cost) * cost);
    assert.equal(value.adapter.stamina, stamina % cost);
    assert.equal(value.ctx.stamina, value.adapter.stamina);
    return { initialStamina: stamina, cost, battles: value.adapter.starts, agentCalls: 0 };
  });
  for (const delay of [0, 1, 10, 50]) await test(`login-delay-${delay}`, async () => {
    const value = await run({ delay, agreement: true }); done(value);
    assert.deepEqual(value.adapter.applied, ['enter_cloud', 'accept_agreement', 'enter_world']);
    assert.equal(value.ctx.agentCalls, 0);
  });
  await test('same-world-different-progress', async () => {
    const scene = await run({ screen: 'world' }); done(scene); assert.equal(scene.adapter.applied.length, 0);
    const stamina = await run({ screen: 'world', stamina: 15 }, 'drain_stamina'); done(stamina);
    assert.equal(stamina.adapter.starts, 1); assert.equal(stamina.ctx.stamina, 5);
  });
  await test('already-insufficient-stamina', async () => {
    const value = await run({ screen: 'world', stamina: 0 }, 'drain_stamina'); done(value);
    assert.deepEqual(value.adapter.applied, ['inspect_stamina', 'return_world']);
  });
  await test('duplicate-command-is-no-op', async () => {
    const adapter = new Simulator({ screen: 'stamina_menu', stamina: 20 });
    const obs = await adapter.observe();
    const command = { id: 'same', action: 'start_battle', observationId: obs.id, epoch: obs.epoch };
    assert.equal((await adapter.execute(command)).status, 'applied');
    assert.equal((await adapter.execute(command)).status, 'duplicate');
    assert.equal(adapter.starts, 1); assert.equal(adapter.stamina, 10);
  });
  await test('crash-after-effect-reconciles-without-repeating', async () => {
    const adapter = new Simulator({ screen: 'world', stamina: 25, crashAfterAction: 'start_battle' });
    let saved;
    const context = newContext('drain_stamina');
    const config = { pollMs: 1000, maxAgentCalls: 0 };
    const first = await new Workflow({ adapter, context, config, save: async c => { saved = structuredClone(c); } }).run();
    assert.equal(first.status, 'blocked'); assert.equal(adapter.starts, 1);
    const resumed = await new Workflow({ adapter, context: saved, config }).run();
    assert.equal(resumed.status, 'completed', resumed.error);
    assert.equal(adapter.starts, 2); assert.equal(resumed.completedBattleIds.length, 2);
    assert.equal(resumed.stamina, 5);
  });
  await test('ambiguous-recognition-blocks-instead-of-first-match', async () => {
    const value = await run({ conflict: true });
    assert.match(value.ctx.error, /recognition_conflict/); assert.equal(value.adapter.applied.length, 0);
  });
  await test('missing-rule-detected-without-silent-success', async () => {
    const value = await run({}, 'enter_scene', { disabledRules: ['enter_world'] });
    assert.match(value.ctx.error, /AGENT_REQUIRED/); assert.equal(value.ctx.phase, 'ensure_scene');
  });
  await test('known-slow-load-does-not-wake-agent', async () => {
    const value = await run({ delay: 70 }, 'enter_scene', { pendingMs: 100000 }); done(value);
    assert.equal(value.ctx.agentCalls, 0);
  });
  await test('unbounded-load-stops', async () => {
    const value = await run({ delay: 10000 }, 'enter_scene', { pendingMs: 5000 });
    assert.match(value.ctx.error, /KNOWN_WAIT_TIMEOUT/); assert.equal(value.adapter.applied.length, 1);
  });
  await test('result-accounting-conflict-blocks', async () => {
    const value = await run({ screen: 'world', stamina: 25, observationHook: obs => { if (obs.screens[0]?.name === 'result') obs.facts.spent = 99; } }, 'drain_stamina');
    assert.equal(value.ctx.error, 'RESULT_ACCOUNTING_CONFLICT'); assert.equal(value.ctx.completedBattleIds.length, 0);
  });
  await test('unexpected-resource-change-blocks', async () => {
    let calls = 0;
    const value = await run({ screen: 'world', stamina: 25, observationHook: obs => { if (obs.screens[0]?.name === 'stamina_menu' && ++calls > 1) obs.facts.stamina += 5; } }, 'drain_stamina');
    assert.equal(value.ctx.error, 'UNEXPLAINED_STAMINA_CHANGE');
  });
  await test('login-requires-human-not-agent', async () => {
    const value = await run({ screen: 'guest' }); assert.equal(value.ctx.status, 'needs_input'); assert.equal(value.ctx.agentCalls, 0);
  });
  await test('stale-agent-reply-blocked', async () => {
    const agent = { decide: async () => ({ observationId: 'old', action: 'enter_world', expected: 'world', reason: '' }) };
    const value = await run({ screen: 'title' }, 'enter_scene', { disabledRules: ['enter_world'], maxAgentCalls: 1 }, agent);
    assert.equal(value.ctx.error, 'STALE_AGENT_RESPONSE'); assert.equal(value.adapter.applied.length, 0);
  });
  await test('agent-cannot-spend-during-login', async () => {
    const agent = { decide: async r => ({ observationId: r.observation.id, action: 'start_battle', expected: 'battle', reason: '' }) };
    const value = await run({ screen: 'title' }, 'enter_scene', { disabledRules: ['enter_world'], maxAgentCalls: 1 }, agent);
    assert.equal(value.ctx.error, 'INVALID_AGENT_CONTRACT'); assert.equal(value.adapter.starts, 0);
  });
  await test('agent-decision-discarded-if-world-changed', async () => {
    const adapter = new Simulator({ screen: 'title' });
    const agent = { decide: async r => { adapter.screen = 'world'; return { observationId: r.observation.id, action: 'enter_world', expected: 'world', reason: '' }; } };
    const result = await new Workflow({ adapter, context: newContext(), agent, config: { disabledRules: ['enter_world'], pollMs: 1000 } }).run();
    assert.equal(result.status, 'completed'); assert.equal(adapter.applied.length, 0);
  });
  await test('session-epoch-change-does-not-replay-progress', async () => {
    const adapter = new Simulator({ epoch: 'new' });
    const result = await new Workflow({ adapter, context: newContext(), config: { maxAgentCalls: 0 } }).run();
    assert.equal(result.error, 'SESSION_EPOCH_CHANGED'); assert.equal(adapter.applied.length, 0);
  });
  await test('real-adapter-cannot-enable-simulated-actions', async () => {
    const context = newContext('drain_stamina', { scope: 'live' }); context.phase = 'grind'; context.stamina = 50;
    assert.deepEqual(enabledActions(context, { targets: [{ label: '开始挑战' }] }, 'stamina_menu'), []);
  });
  await test('reauthentication-resumes-battle-context', async () => {
    let interrupted = false;
    const adapter = new Simulator({ screen: 'world', stamina: 15, observationHook: (obs, sim) => {
      if (sim.screen === 'battle' && interrupted === false) interrupted = 'armed';
      else if (interrupted === 'armed') { obs.screens = [{ name: 'login', score: 1 }]; interrupted = true; }
    } });
    const context = newContext('drain_stamina');
    const config = { pollMs: 1000, maxAgentCalls: 0 };
    const first = await new Workflow({ adapter, context, config }).run();
    assert.equal(first.status, 'needs_input'); assert.equal(first.activeBattleId, 'battle-1');
    const resumed = await new Workflow({ adapter, context: structuredClone(first), config }).run();
    assert.equal(resumed.status, 'completed', resumed.error); assert.equal(adapter.starts, 1);
    assert.equal(resumed.consumed, 10);
  });
  await test('stale-observation-is-ignored', async () => {
    let replayed = false;
    const value = await run({ screen: 'world', observationHook: obs => {
      if (obs.seq === 2 && !replayed) { obs.seq = 1; replayed = true; }
    } }); done(value);
    assert(value.events.some(e => e.type === 'stale_observation_ignored'));
  });
  await test('daily-task-scope-change-blocks-old-progress', async () => {
    const adapter = new Simulator({ taskKey: 'tomorrow' });
    const result = await new Workflow({ adapter, context: newContext() }).run();
    assert.equal(result.error, 'TASK_SCOPE_CHANGED'); assert.equal(adapter.applied.length, 0);
  });
  await test('account-switch-blocks-old-progress', async () => {
    const value = await run({ observationHook: obs => { if (obs.seq > 2) obs.facts.accountId = 'another-account'; } });
    assert.equal(value.ctx.error, 'ACCOUNT_CHANGED');
  });
  await test('invalid-cost-rejected', async () => {
    for (const cost of [0, -1, NaN, 1.5]) assert.throws(() => newContext('drain_stamina', { cost }), /INVALID_COST/);
  });
  await test('known-load-can-exceed-action-timeout-without-agent', async () => {
    const value = await run({ delay: 110 }, 'enter_scene', { pendingMs: 5000, loadingMs: 180000 });
    done(value); assert.equal(value.ctx.agentCalls, 0);
  });
  await test('telemetry-only-frame-is-loading-not-unknown', async () => {
    const items = ['不稳定', 'CNPR0DWin4.5.0_UID:123456789'].map(text => ({ text, confidence: 1, box: [[0,0],[50,0],[50,20],[0,20]] }));
    const result = classify({ dom: { player: true }, items, size: { width: 1440, height: 900 } });
    assert.equal(result.screens[0].name, 'loading');
  });
  await test('compatibility-recovery-rejoins-login-rules', async () => {
    const value = await run({ screen: 'compatibility_error' }); done(value);
    assert.equal(value.ctx.agentCalls, 0);
    assert.deepEqual(value.adapter.applied, ['switch_compatibility', 'enter_cloud', 'enter_world']);
  });
  await test('persistent-codec-failure-does-not-restart-forever', async () => {
    const value = await run({ screen: 'compatibility_error', repeatCompatibility: true });
    assert.equal(value.ctx.status, 'blocked');
    assert.equal(value.adapter.applied.filter(a => a === 'switch_compatibility').length, 1);
  });
  await test('codec-error-modal-wins-over-background-world', async () => {
    const labels = ['派对车厢', 'Enter', 'UID:123456789', '加载失败，尝试开启兼容模式', '立即切换'];
    const items = labels.map((text,i) => ({ text, confidence: 1, box: [[100,i*100],[200,i*100],[200,i*100+30],[100,i*100+30]] }));
    assert.equal(classify({ dom: { player: true }, items, size: { width: 1440, height: 709 } }).screens[0].name, 'compatibility_error');
  });
  await test('idle-disconnect-rejoins-existing-account-without-agent', async () => {
    const value = await run({ screen: 'disconnected' }); done(value);
    assert.equal(value.ctx.agentCalls, 0);
    assert.deepEqual(value.adapter.applied, ['exit_disconnected', 'enter_cloud', 'enter_world']);
  });
  await test('disconnect-modal-is-not-success-even-with-world-hud', async () => {
    const items = [
      { text: '派对车厢', x: 100, y: 20 }, { text: 'Enter', x: 100, y: 650 },
      { text: 'UID:123456789', x: 100, y: 680 }, { text: '连接中断', x: 650, y: 270 },
      { text: '退出游戏', x: 650, y: 350 },
    ].map(({ text,x,y }) => ({ text, confidence: 1, box: [[x,y],[x+100,y],[x+100,y+20],[x,y+20]] }));
    assert.equal(classify({ dom: { player: true }, items, size: { width: 1440, height: 709 } }).screens[0].name, 'disconnected');
  });
  const report = { generatedAt: new Date().toISOString(), total: results.length, passed: results.filter(x => x.passed).length,
    failed: results.filter(x => !x.passed).length, simulatedOnly: true, results };
  await fs.mkdir(path.resolve('artifacts', 'verification'), { recursive: true });
  await fs.writeFile(path.resolve('artifacts', 'verification', 'simulation.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ total: report.total, passed: report.passed, failed: report.failed }));
  if (report.failed) process.exitCode = 1;
})();
