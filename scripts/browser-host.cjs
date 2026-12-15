const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { BrowserAdapter } = require('../src/browser-adapter.cjs');
const { CodexAgent } = require('../src/codex-agent.cjs');
const root = require('../src/data-root.cjs');
const directory = path.join(root, 'artifacts', 'host');
const registry = path.join(directory, 'connection.json');
const startupFailurePath=path.join(directory,'startup-failure.json');
const startupStartedAt=new Date().toISOString();
let browser, adapter, server, active = null, last = null, shuttingDown = false;
const taskQueue=new (require('../src/task-queue.cjs').TaskQueue)();
const token = crypto.randomBytes(32).toString('hex');

async function atomic(file, data) {
  await fs.writeFile(file + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
  await fs.rename(file + '.tmp', file);
}
async function shutdown() {
  if (shuttingDown) return; shuttingDown = true;
  adapter?.close(); await browser?.close().catch(() => {});
  await fs.unlink(registry).catch(() => {});
  await fs.unlink(path.join(directory, 'host.lock')).catch(() => {});
  server?.close(); process.exit(0);
}
async function run(options) {
  if (options.goal && options.goal !== 'enter_scene') throw new Error('LIVE_ONLY_SUPPORTS_ENTER_SCENE');
  if (active) throw new Error('WORKFLOW_ALREADY_RUNNING');
  if (options.phone && !options.requireSession) adapter.setPhone(options.phone);
  // Reload the rule engine/detector between runs without touching Chrome or the game.
  for (const module of ['../src/workflow.cjs', '../src/screen.cjs']) delete require.cache[require.resolve(module)];
  const { Workflow, newContext } = require('../src/workflow.cjs');
  const context = newContext('enter_scene', { scope: 'live', epoch: adapter.epoch });
  context.lastSeq = adapter.seq;
  const runDir = path.join(directory, 'runs', context.runId);
  await fs.mkdir(runDir, { recursive: true });
  active = { runId: context.runId, directory: runDir };
  last = context;
  const engine = new Workflow({ adapter, context,
    agent: options.allowAgent ? new CodexAgent(path.join(runDir, 'agent')) : null,
    config: { requireSession: !!options.requireSession, maxAgentCalls: options.allowAgent ? 2 : 0, pollMs: Math.max(5000, Number(process.env.OCR_INTERVAL_MS || 5000)) },
    save: async state => { last = state; await atomic(path.join(runDir, 'context.json'), state); await atomic(path.join(directory, 'last-run.json'), state); },
    event: async event => { await fs.appendFile(path.join(runDir, 'events.jsonl'), JSON.stringify({ time: new Date().toISOString(), ...event }) + '\n'); },
  });
  engine.run().then(async result => {
    if (result.status === 'completed') await require('../src/capture.cjs').capture(adapter.page, path.join(runDir, 'character-scene.png'), adapter.ocr);
  }).catch(async error => { last = { ...last, status: 'blocked', error: error.message }; await atomic(path.join(directory, 'last-run.json'), last); })
    .finally(() => { active = null; });
  return { runId: context.runId, directory: runDir };
}
(async () => {
  await fs.mkdir(directory, { recursive: true });
  const lock = path.join(directory, 'host.lock');
  try { await fs.writeFile(lock, String(process.pid), { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(await fs.readFile(lock, 'utf8'));
    let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
    if (alive) throw new Error('EXISTING_HOST_PROCESS:' + pid);
    await fs.unlink(lock); await fs.writeFile(lock, String(process.pid), { flag: 'wx' });
  }
  const secondaryLaunch=require('../src/secondary-browser-launch.cjs');
  const secondaryPlan=process.env.HONKAI_SECONDARY_PLAN
    ?await secondaryLaunch.prepare(process.env.HONKAI_SECONDARY_PLAN,process.env.HONKAI_SECONDARY_LAUNCH_ID,path.join(root,'.browser-workflow')):null;
  if(process.env.HONKAI_SECONDARY_BOUNDS&&!secondaryPlan)throw Error('SECONDARY_PLAN_REQUIRED');
  const launchOptions=require('../src/browser-options.cjs')(secondaryPlan
    ?{...process.env,BROWSER_CHANNEL:'chrome',HONKAI_BACKGROUND:'0',HONKAI_SECONDARY_BOUNDS:JSON.stringify(secondaryPlan.initialBounds)}:process.env);
  browser = await chromium.launchPersistentContext(path.join(root, '.browser-workflow'),launchOptions);
  browser.on('close', shutdown);
  if(secondaryPlan){
    if(browser.pages().length!==1||browser.pages()[0].url()!=='about:blank')throw Error('SECONDARY_INITIAL_PAGE_NOT_BLANK');
    await secondaryLaunch.verifyInitialAndResize(secondaryPlan);
  }
  await browser.addInitScript(require('../src/video-metrics.cjs').install);
  const page = browser.pages().find(p => p.url().startsWith('https://sr.mihoyo.com/cloud')) || browser.pages()[0] || await browser.newPage();
  page.setDefaultTimeout(15000);
  if (!page.url().startsWith('https://sr.mihoyo.com/cloud')) await page.goto('https://sr.mihoyo.com/cloud/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  adapter = new BrowserAdapter(page, directory);
  adapter.browserMode=launchOptions.headless?'headless':'headed';
   adapter.queueDailyTimeout=cleanup=>taskQueue.run(cleanup);
  server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401); res.end('{}'); return; }
    try {
      let result;
      if (shuttingDown && req.url !== '/status') throw Error('HOST_SHUTTING_DOWN');
      if (req.url === '/status' && req.method === 'GET') result = { pid: process.pid, shuttingDown, active, last, epoch: adapter.epoch, browserLaunches: 1, browserMode:adapter.browserMode,
        ...(process.env.HONKAI_SECONDARY_LAUNCH_ID?{secondaryLaunchId:process.env.HONKAI_SECONDARY_LAUNCH_ID}:{}),url:adapter.page.url() };
      else if (req.url === '/observe' && req.method === 'POST') {
        if (active) throw new Error('WORKFLOW_ALREADY_RUNNING');
        result = await adapter.observe();
      } else if (req.url === '/task' && req.method === 'POST') {
        let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 10000) throw new Error('REQUEST_TOO_LARGE'); }
        const input = JSON.parse(body || '{}');
        result=await taskQueue.run(async()=>{
        if(active)throw Error('WORKFLOW_ALREADY_RUNNING');
        active = { type: 'relic' };
        try {
          const file = require.resolve('../src/relic-task.cjs'); delete require.cache[file];
          return await require(file).handle(adapter, input);
        } finally { active = null; }
        });
      } else if (req.url === '/input' && req.method === 'POST') {
        let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 1000) throw new Error('REQUEST_TOO_LARGE'); }
        const input = JSON.parse(body);
        if (!active || last?.status !== 'needs_input') throw new Error('WORKFLOW_NOT_WAITING_FOR_INPUT');
        if (input.code && ['verification_code', 'code_rejected'].includes(last.inputReason)) adapter.setCode(input.code);
        else if (input.phone && last.inputReason === 'phone_required') adapter.setPhone(input.phone);
        else throw new Error('UNEXPECTED_INPUT');
        result = { accepted: true, runId: active.runId, revision: last.revision };
      } else if (req.url === '/run' && req.method === 'POST') {
        let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 10000) throw new Error('REQUEST_TOO_LARGE'); }
        result = await run(JSON.parse(body || '{}'));
      } else if (req.url === '/shutdown' && req.method === 'POST') {
        let body='';for await(const chunk of req){body+=chunk;if(body.length>1000)throw Error('REQUEST_TOO_LARGE');}
        const shutdownInput=JSON.parse(body||'{}');
        if(Object.hasOwn(shutdownInput,'expectedSecondaryLaunchId')&&
          shutdownInput.expectedSecondaryLaunchId!==process.env.HONKAI_SECONDARY_LAUNCH_ID)
          throw Error('SECONDARY_SHUTDOWN_OWNER_MISMATCH');
        res.end(JSON.stringify({ closing: true, pid: process.pid })); setImmediate(shutdown); return;
      } else { res.writeHead(404); res.end('{}'); return; }
      res.end(JSON.stringify(result));
    } catch (error) { res.writeHead(409); res.end(JSON.stringify({ error: error.message })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await atomic(registry, { pid: process.pid, port: server.address().port, token });
  console.log(JSON.stringify({ status: 'ready', pid: process.pid }));
})().catch(async error => {
  if(!error.code && /browserType\.launchPersistentContext: Target page, context or browser has been closed/.test(error.message))
    error.code='BROWSER_PROCESS_EXITED_BEFORE_READY';
  const {startupFailureRecord,safeFailureCode}=require('../src/secondary-browser-launch.cjs');
  const failure=startupFailureRecord(error,{pid:process.pid,secondaryLaunchId:process.env.HONKAI_SECONDARY_LAUNCH_ID||null,
    startedAt:startupStartedAt,evidencePath:error.evidencePath||process.env.HONKAI_SECONDARY_PLAN||null});
  // Save the same-launch, noncredential failure before closing our browser:
  // the browser close handler may terminate this host during cleanup.
  await atomic(startupFailurePath,failure).catch(writeError=>console.error('HOST_START_FAILURE_RECORD_WRITE_FAILED:'+safeFailureCode(writeError)));
  console.error(error.message);
  adapter?.close(); await browser?.close().catch(() => {});
  process.exitCode = 1;
});
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
