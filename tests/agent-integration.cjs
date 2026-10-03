const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Workflow, newContext } = require('../src/workflow.cjs');
const { Simulator } = require('../src/simulator.cjs');
const { CodexAgent } = require('../src/codex-agent.cjs');
const directory = path.resolve('artifacts', 'verification', 'real-agent');

async function scenario(goal, options, omitted = []) {
  const adapter = new Simulator(options), events = [];
  const context = newContext(goal);
  const engine = new Workflow({ adapter, context, agent: new CodexAgent(directory),
    event: async event => events.push(event), config: { pollMs: 1000, disabledRules: omitted, maxAgentCalls: 1 } });
  const result = await engine.run();
  assert.equal(result.status, 'completed', result.error);
  return { phase: result.phase, status: result.status, stamina: result.stamina, consumed: result.consumed,
    completed: result.completedBattleIds.length, calls: result.agentCalls, actions: adapter.applied, events };
}

(async () => {
  await fs.mkdir(directory, { recursive: true });
  const selected = process.argv.find(a => a.startsWith('--case='))?.slice(7);
  const cases = selected ? await fs.readFile(path.join(directory, 'report.json'), 'utf8').then(s => JSON.parse(s).cases).catch(() => []) : [];
  for (const spec of [
    { name: 'missing-title-rule-and-detector', goal: 'enter_scene', options: { screen: 'title', titleImage: path.resolve('artifacts/current.png') }, omitted: ['enter_world'], omitDetector: 'title' },
    { name: 'same-world-needs-resource-inspection', goal: 'drain_stamina', options: { screen: 'world', stamina: 5, worldImage: path.resolve('artifacts/character-scene.png') }, omitted: ['inspect_stamina'] },
    { name: 'settlement-keeps-exactly-one-resource-debit', goal: 'drain_stamina', options: { screen: 'world', stamina: 15 }, omitted: ['ack_result'] },
    { name: 'missing-compatibility-recovery', goal: 'enter_scene', options: { screen: 'compatibility_error', compatibilityImage: path.resolve('artifacts/verification/compatibility.png') }, omitted: ['switch_compatibility'], omitDetector: 'compatibility_error' },
  ]) {
    if (selected && spec.name !== selected) continue;
    console.log('Testing real Codex recovery:', spec.name);
    const baseline = await scenario(spec.goal, spec.options);
    const recovered = await scenario(spec.goal, { ...spec.options, omitDetector: spec.omitDetector }, spec.omitted);
    assert.equal(baseline.calls, 0); assert.equal(recovered.calls, 1);
    for (const key of ['phase', 'status', 'stamina', 'consumed', 'completed', 'actions']) assert.deepEqual(recovered[key], baseline[key], key);
    const prior = cases.findIndex(c => c.name === spec.name);
    if (prior >= 0) cases.splice(prior, 1);
    cases.push({ name: spec.name, passed: true, baseline, recovered });
    await fs.writeFile(path.join(directory, 'report.json'), JSON.stringify({ cases }, null, 2));
    console.log('PASS:', spec.name);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
