const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFile(path.join(root, file), 'utf8').then(JSON.parse).catch(() => null);
(async () => {
  const simulation = await read('artifacts/verification/simulation.json');
  const replay = await read('artifacts/verification/replay.json');
  const agent = await read('artifacts/verification/real-agent/report.json');
  const browser = await read('artifacts/verification/browser-fixture/report.json');
  const login = await read('artifacts/verification/login/report.json');
  const liveLogin = await read('artifacts/verification/live-login.json');
  const live = await read('artifacts/host/last-run.json');
  const result = {
    generatedAt: new Date().toISOString(),
    simulation: { total: simulation?.total, passed: simulation?.passed, failed: simulation?.failed,
      generatedStaminaCases: simulation?.results.filter(x => x.name.startsWith('stamina-seed-')).length },
    replay: { passed: replay?.passed, agentCalls: replay?.context.agentCalls },
    offlineBrowser: browser ? { cases: browser.results.length, passed: browser.results.filter(r => r.passed).length,
      networkAccess: browser.networkAccess, realGameLaunches: browser.realGameLaunches } : null,
    offlineLogin: login ? { cases: login.results.length, passed: login.results.filter(r => r.passed).length, realSmsSent: login.realSmsSent } : null,
    actualCodexRecovery: agent?.cases.map(c => ({ name: c.name, passed: c.passed, calls: c.recovered.calls,
      equivalentActions: JSON.stringify(c.baseline.actions) === JSON.stringify(c.recovered.actions), resourceConsumed: c.recovered.consumed })),
    live: live ? { runId: live.runId, status: live.status, phase: live.phase, agentCalls: live.agentCalls, actions: live.actions,
      passed: live.status === 'completed' && live.phase === 'done' && live.agentCalls === 0 } : null,
    liveAuthentication: liveLogin,
    actualStaminaOperations: 0,
    qualification: 'Simulation results are test coverage, not an estimate of real-world reliability.',
  };
  await fs.writeFile(path.join(root, 'artifacts/verification/summary.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
})();
