const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { OcrClient } = require('../src/ocr-client.cjs');
const { classify } = require('../src/screen.cjs');
const { Workflow, newContext } = require('../src/workflow.cjs');
const { Simulator } = require('../src/simulator.cjs');

(async () => {
  const ocr = new OcrClient();
  const fixtures = {};
  try {
    for (const [name, file] of Object.entries({ title: 'current.png', world: 'character-scene.png', compatibility_error: 'verification/compatibility.png', disconnected: 'verification/disconnected.png' })) {
      const screenshot = path.resolve('artifacts', file);
      const png = await fs.readFile(screenshot);
      const size = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
      const items = await ocr.read(screenshot);
      const result = classify({ dom: { player: true }, items, size });
      assert.equal(result.screens[0]?.name, name);
      fixtures[name] = { ...result, size, screenshot };
    }
    const adapter = new Simulator({ observationHook: obs => {
      const fixture = fixtures[obs.screens[0]?.name];
      if (fixture) Object.assign(obs, fixture);
    } });
    const events = [];
    const result = await new Workflow({ adapter, context: newContext(), event: async e => events.push(e), config: { pollMs: 1000, maxAgentCalls: 0 } }).run();
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.agentCalls, 0);
    await fs.writeFile(path.resolve('artifacts/verification/replay.json'), JSON.stringify({ passed: true, screenshots: Object.keys(fixtures),
      actions: adapter.applied, context: result, events, actualBrowserOperations: 0 }, null, 2));
    console.log('PASS: archived screenshots -> real OCR -> recognizer -> workflow, agent calls 0');
  } finally { ocr.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
