const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Workflow, newContext } = require('../src/workflow.cjs');
const { BrowserAdapter } = require('../src/browser-adapter.cjs');

// All requests are fulfilled locally. The fixture never contacts the login service.
const main = `<meta charset="utf-8"><button id="start">开始游戏</button>
<iframe style="display:none;width:700px;height:400px" src="https://user.mihoyo.com/login-platform/fixture"></iframe>
<button id="enter" style="display:none">进入游戏</button><script>
start.onclick=()=>{start.style.display='none';document.querySelector('iframe').style.display='block'};
window.addEventListener('message',e=>{if(e.data==='authenticated'){document.querySelector('iframe').style.display='none';enter.style.display='block'}});
enter.onclick=()=>{document.body.dataset.world='true';enter.style.display='none'};
</script>`;
const login = `<meta charset="utf-8"><button>短信登录</button><input placeholder="手机号">
<label class="el-checkbox"><input style="display:none" type="checkbox">同意协议</label>
<button id="sms">获取验证码</button><input placeholder="验证码" id="code"><button id="submit">登录</button><p id="error"></p>
<script>window.sent=0;window.submitted=0;
sms.onclick=()=>{window.sent++;sms.textContent='重新发送(59)'};
code.oninput=()=>error.textContent='';
submit.onclick=()=>{window.submitted++;if(code.value==='654321')parent.postMessage('authenticated','*');else error.textContent='验证码错误'};
</script>`;

(async () => {
  const directory = path.resolve('artifacts/verification/login');
  await fs.mkdir(directory, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const results = [];
  try {
    for (const mode of ['success', 'wrong-then-correct', 'session-only', 'input-timeout', 'manual-login']) {
      const context = await browser.newContext();
      const page = await context.newPage();
      page.bringToFront=async()=>{throw Error("BACKGROUND_LOGIN_MUST_NOT_ACTIVATE_WINDOW");};
      await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: route.request().url().includes('login-platform') ? login : main }));
      await page.goto('https://fixture.invalid/');
      const runDir = path.join(directory, mode); await fs.mkdir(runDir, { recursive: true });
      const adapter = new BrowserAdapter(page, runDir);
      adapter.setPhone('13300000000');
      const originalObserve = adapter.observe.bind(adapter);
      adapter.observe = async () => {
        const observation = await originalObserve();
        // This test isolates real iframe login; game HUD/OCR has its own browser-fixture test.
        if (await page.evaluate(() => document.body.dataset.world === 'true')) observation.screens = [{ name: 'world', score: 1 }];
        return observation;
      };
      let supplied = 0;
      const events = [];
      const engine = new Workflow({ adapter, context: newContext('enter_scene', { scope: 'live', epoch: adapter.epoch }),
        config: { pollMs: 10, totalMs: 30000, inputMs: mode === 'input-timeout' ? 50 : 30000, maxAgentCalls: 0, requireSession: mode === 'session-only' },
        event: async event => {
          events.push(event);
          if (event.type === 'input_required' && !['session-only', 'input-timeout'].includes(mode)) {
            if (mode === 'manual-login') await page.evaluate(() => window.postMessage('authenticated', '*'));
            else {
              const code = mode === 'wrong-then-correct' && supplied === 0 ? '000000' : '654321';
              adapter.setCode(code); supplied++;
              assert.throws(() => adapter.setCode(code), /CODE_ALREADY_QUEUED/);
            }
          }
        } });
      try {
        const result = await engine.run();
        const counts = await adapter.loginFrame().evaluate(() => ({ sent: window.sent, submitted: window.submitted }));
        if (mode === 'session-only') {
          assert.equal(result.status, 'needs_input'); assert.equal(result.inputReason, 'session_required'); assert.equal(counts.sent, 0);
        } else if (mode === 'input-timeout') {
          assert.equal(result.error, 'INPUT_TIMEOUT'); assert.equal(counts.sent, 1); assert.equal(counts.submitted, 0);
        } else {
          assert.equal(result.status, 'completed', result.error); assert.equal(result.phase, 'done');
          assert.equal(counts.sent, 1);
          assert.equal(counts.submitted, mode === 'manual-login' ? 0 : mode === 'wrong-then-correct' ? 2 : 1);
          assert.equal(adapter.code, null); assert.equal(adapter.smsSent, false);
        }
        assert.equal(result.agentCalls, 0);
        const logged = JSON.stringify({ result, events });
        assert(!logged.includes('654321') && !logged.includes('13300000000'));
        results.push({ name: mode, passed: true, status: result.status, ...counts, agentCalls: result.agentCalls });
      } finally { adapter.close(); await context.close(); }
    }
    await fs.writeFile(path.join(directory, 'report.json'), JSON.stringify({ networkAccess: false, realSmsSent: 0, terminalWorldSimulated: true, results }, null, 2));
    console.log(JSON.stringify({ cases: results.length, passed: results.length, results }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
