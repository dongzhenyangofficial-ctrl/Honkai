const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { BrowserAdapter } = require('../src/browser-adapter.cjs');
const { check } = require('../src/runtime-guard.cjs');

(async () => {
  const directory = path.resolve('artifacts/verification/login-overlay');
  await fs.mkdir(directory, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  const adapter = new BrowserAdapter(page, directory);
  const execute = (o, action) => adapter.execute({ id: `${o.id}:${action}`, epoch: o.epoch, observationId: o.id, action });
  try {
    await page.setContent(`<meta charset="utf-8"><button onclick="window.entered=(window.entered||0)+1">进入游戏</button>
      <div style="display:none">我知道了</div>`);
    let o = await adapter.observe();
    assert.equal(o.screens[0].name, 'authenticated');
    // Reproduce the real race: the notice appears after the home-page screenshot.
    await page.evaluate(() => {
      const modal = document.createElement('div');
      modal.className = 'van-overlay clg-blur-filter-overlay';
      modal.style = 'position:fixed;inset:0;background:#ddd;z-index:100';
      modal.innerHTML = '<p>版本福利时长发放</p><p>您的免费时长已领取至上限</p><button onclick="this.parentElement.remove()">我知道了</button>';
      document.body.append(modal);
    });
    const result = await execute(o, 'enter_cloud');
    assert.equal(result.status, 'uncertain');
    assert.equal(await page.evaluate(() => window.entered || 0), 0);
    o = await adapter.observe();
    assert.equal(o.screens[0].name, 'notice');
    assert.equal((await execute(o, 'dismiss_notice')).status, 'applied');
    o = await adapter.observe();
    assert.equal(o.screens[0].name, 'authenticated');
    assert.equal((await execute(o, 'enter_cloud')).status, 'applied');
    assert.equal(await page.evaluate(() => window.entered), 1);
    await page.evaluate(() => {
      const el = document.createElement('div'); el.className = 'van-overlay';
      el.style = 'position:fixed;inset:0;background:#ddd'; document.body.append(el);
    });
    o = await adapter.observe();
    assert.equal(o.screens[0].name, 'loading');
    const guard = { status: 'running' };
    assert.equal(check(guard, o, 'loading', 1000), true);
    assert.equal(check(guard, o, 'loading', 181000), false);
    assert.equal(guard.error, 'WAIT_TIMEOUT:loading');
    console.log('PASS late overlay: no click-through, reobserve, visible notice, enter once, bounded unknown overlay');
  } finally { adapter.close(); await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
