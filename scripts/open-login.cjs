const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs/promises');
const root = path.resolve(__dirname, '..');
(async () => {
  const context = await chromium.launchPersistentContext(path.join(root, '.browser-profile'), {
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    headless: process.env.HEADLESS === '1',
    viewport: { width: 1440, height: 900 },
  });
  try {
    const page = context.pages()[0] || await context.newPage();
    await page.goto('https://sr.mihoyo.com/cloud/', { waitUntil: 'domcontentloaded' });
    await page.getByText('开始游戏', { exact: true }).click();
    const login = page.frameLocator('iframe').getByText('短信登录', { exact: true });
    await login.waitFor({ state: 'visible', timeout: 30000 });
    await fs.mkdir(path.join(root, 'artifacts'), { recursive: true });
    await page.screenshot({ path: path.join(root, 'artifacts', 'login.png') });
    console.log(JSON.stringify({ status: 'login_required', url: page.url(), screenshot: 'artifacts/login.png' }));
    if (process.env.HEADLESS === '1') await context.close();
    // Headed mode stays open for the user to log in. Close Chrome to finish.
  } catch (error) {
    console.error(error.message);
    await context.close();
    process.exitCode = 1;
  }
})();
