'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createSession, createTransport } = require('../src/exploration-session.cjs');
async function main() {
  const args = process.argv.slice(2), get = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
  if (args.includes('--help')) {
    console.log('Usage: node scripts/exploration-session.cjs --state SESSION.json --request REQUEST.json|- [--connection HOST_CONNECTION.json]\nJSON operations: init, status, capture, review, point, budgetReview, calibrate, route, step, loginAction, abandon/skip, invalidate, rebind, release, exit. One finite action per step; the next step needs a review of its returned frame. No browser is launched.'); return;
  }
  const statePath = get('--state'), requestPath = get('--request');
  if (!statePath || !requestPath) throw Error('STATE_AND_REQUEST_REQUIRED_USE_HELP');
  let content;
  if (requestPath === '-') { const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk); content = Buffer.concat(chunks).toString('utf8'); }
  else content = await fs.readFile(requestPath, 'utf8');
  const connectionPath = get('--connection') ?? path.join(require('../src/data-root.cjs'), 'artifacts', 'host', 'visible-connection.json');
  const session = createSession({ statePath, request: createTransport(connectionPath) });
  const result = await session.run(JSON.parse(content)); console.log(JSON.stringify(result, null, 2));
  if (result.ok === false) process.exitCode = 2;
}
main().catch(error => { console.error(JSON.stringify({ ok: false, error: error.message })); process.exitCode = 1; });
