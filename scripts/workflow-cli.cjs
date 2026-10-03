const fs = require('node:fs/promises');
const sync = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = require('../src/data-root.cjs');
const directory = path.join(root, 'artifacts', 'host');
const registry = path.join(directory, 'connection.json');
async function request(route, body) {
  const connection = JSON.parse(await fs.readFile(registry, 'utf8'));
  const response = await fetch(`http://127.0.0.1:${connection.port}${route}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(route === '/observe' ? 60000 : 10000),
  });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result;
}
async function start() {
  try { return await request('/status'); } catch {}
  await fs.mkdir(directory, { recursive: true });
  try {
    const prior = JSON.parse(await fs.readFile(registry, 'utf8'));
    let alive = true; try { process.kill(prior.pid, 0); } catch { alive = false; }
    if (alive) throw new Error('Host process exists but is not responding; refusing to open another browser.');
  } catch (error) { if (error.message.startsWith('Host process')) throw error; }
  const out = sync.openSync(path.join(directory, 'host.log'), 'a');
  const child = spawn(process.execPath, [path.join(__dirname, 'browser-host.cjs')], {
    cwd: root, detached: true, windowsHide: true, stdio: ['ignore', out, out],
  });
  child.unref(); sync.closeSync(out);
  for (let i = 0; i < 90; i++) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    try { return await request('/status'); } catch {}
  }
  throw new Error('HOST_START_TIMEOUT: inspect artifacts/host/host.log; no automatic restart.');
}
async function waitForRun(afterRevision = -1) {
  const deadline = Date.now() + 660000;
  while (Date.now() < deadline) {
    const status = await request('/status');
    if (status.active && status.last?.status === 'needs_input' && status.last.revision > afterRevision) return status;
    if (!status.active) {
      if (status.last?.status === 'blocked') process.exitCode = 1;
      if (status.last?.status === 'needs_input') process.exitCode = 2;
      return status;
    }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  throw new Error('CLIENT_WAIT_TIMEOUT: browser and workflow are left running.');
}
(async () => {
  const command = process.argv[2] || 'status';
  let result;
  if (command === 'start') result = await start();
  else if (command === 'status') result = await request('/status');
  else if (command === 'observe') result = await request('/observe', {});
  else if (command === 'close') result = await request('/shutdown', {});
  else if (command === 'wait') result = await waitForRun();
  else if (command === 'code') {
    const before = await request('/status');
    result = await request('/input', { code: process.env.HONKAI_CODE || process.argv[3] });
    if (process.argv.includes('--wait')) result = await waitForRun(result.revision ?? before.last?.revision ?? 0);
  }
  else if (command === 'phone') result = await request('/input', { phone: process.env.HONKAI_PHONE || process.argv[3] });
  else if (command === 'run') {
    const phoneIndex = process.argv.indexOf('--phone');
    await start(); result = await request('/run', { goal: 'enter_scene', allowAgent: process.argv.includes('--allow-agent'),
      requireSession: process.argv.includes('--require-session'), phone: phoneIndex >= 0 ? process.argv[phoneIndex + 1] : process.env.HONKAI_PHONE });
    result.accepted = true;
    if (process.argv.includes('--wait')) result = await waitForRun();
  } else throw new Error('Commands: start | run [--phone NUMBER] [--allow-agent] [--wait] | code | phone | wait | status | observe | close');
  console.log(JSON.stringify(result, null, 2));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
