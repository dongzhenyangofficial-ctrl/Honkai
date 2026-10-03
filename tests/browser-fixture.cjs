const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Workflow, newContext } = require('../src/workflow.cjs');
const { BrowserAdapter } = require('../src/browser-adapter.cjs');

// In-memory synthetic UI only: never navigates to mihoyo and has no game credentials.
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font-family:'Microsoft YaHei',sans-serif}button{font-size:28px;margin:100px}
canvas{display:none;width:100vw;height:100vh}
</style><button id="enter">进入游戏</button><canvas width="1280" height="720"></canvas><script>
const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d');let stage='home';
function draw(){ctx.fillStyle='#15304c';ctx.fillRect(0,0,1280,720);ctx.fillStyle='white';ctx.font='28px Microsoft YaHei';
if(stage==='title'){ctx.fillText('模拟游戏标题',500,250);ctx.fillText('点击进入',570,640)}
if(stage==='world'){ctx.fillText('模拟车厢',80,35);ctx.fillText('Enter',80,665);ctx.fillText('UID:100000001',80,710);ctx.fillStyle='#8accca';ctx.fillRect(600,220,60,300)}}
document.querySelector('#enter').onclick=()=>{document.querySelector('#enter').style.display='none';canvas.style.display='block';stage='title';draw()};
canvas.onclick=event=>{if(stage==='title'){const box=canvas.getBoundingClientRect();if((event.clientY-box.y)/box.height>0.8){stage='world';draw()}}};
</script>`;

(async () => {
  const directory = path.resolve('artifacts/verification/browser-fixture');
  await fs.mkdir(directory, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const results = [];
  try {
    for (const resize of [false, true]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
      const page = await context.newPage();
      // Keep the test demonstrably offline, including subresource requests.
      await page.route('**/*', route => route.abort());
      await page.setContent(html);
      const runDir = path.join(directory, resize ? 'resized' : 'original');
      await fs.mkdir(runDir, { recursive: true });
      const adapter = new BrowserAdapter(page, runDir);
      const events = [];
      try {
        const workflow = new Workflow({ adapter, context: newContext('enter_scene', { scope: 'live', epoch: adapter.epoch }),
          config: { pollMs: 1000, maxAgentCalls: 0 }, event: async event => {
            events.push(event);
            if (resize && event.type === 'action_issued' && event.action === 'enter_cloud') await page.setViewportSize({ width: 1000, height: 700 });
          } });
        const result = await workflow.run();
        assert.equal(result.status, 'completed', result.error); assert.equal(result.agentCalls, 0);
        assert.equal(result.actions, 2);
        results.push({ resize, passed: true, status: result.status, actions: result.actions, agentCalls: result.agentCalls, events });
      } finally { adapter.close(); await context.close(); }
    }
    await fs.writeFile(path.join(directory, 'report.json'), JSON.stringify({ networkAccess: false, realGameLaunches: 0, results }, null, 2));
    console.log('PASS: offline DOM -> Canvas -> OCR -> mouse -> character scene, including resize and 1.5x DPI');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
