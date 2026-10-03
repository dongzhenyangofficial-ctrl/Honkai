const { chromium } = require('playwright');
(async () => {
 const context = await chromium.launchPersistentContext('.browser-profile', { channel: 'chrome', headless: false, viewport: { width: 1440, height: 900 } });
 const page = context.pages()[0] || await context.newPage();
 await page.goto('https://sr.mihoyo.com/cloud/', { waitUntil: 'domcontentloaded' });
 await page.getByText('开始游戏', {exact:true}).click();
 await page.waitForTimeout(5000);
 for (const frame of page.frames()) console.log('FRAME',frame.url(),await frame.locator('body').innerText());
 await page.screenshot({path:'artifacts/login.png'});
})();
