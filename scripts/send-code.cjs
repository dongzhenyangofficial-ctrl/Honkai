const { chromium } = require('playwright');
const readline = require('node:readline');
(async () => {
 const context = await chromium.launchPersistentContext('.browser-workflow', { channel: 'chrome', headless: false, viewport: { width: 1440, height: 900 } });
 const page = context.pages()[0] || await context.newPage();
 await page.goto('https://sr.mihoyo.com/cloud/', { waitUntil: 'domcontentloaded' });
 await page.getByText('开始游戏', {exact:true}).click({timeout:5000}).catch(() => {});
 const frame = page.frameLocator('iframe[src*="user.mihoyo.com"]');
 await frame.getByText('短信登录', {exact:true}).waitFor({state:'visible'});
 await frame.getByPlaceholder('手机号', {exact:true}).fill(process.env.HONKAI_PHONE);
 await frame.getByText('获取验证码', {exact:true}).click();
 const agree = frame.getByText('同意', {exact:true});
 if (await agree.waitFor({state:'visible',timeout:3000}).then(()=>true).catch(()=>false)) await agree.click();
 await page.waitForTimeout(4000);
 console.log(await frame.locator('body').innerText());
 console.log('FRAMES',page.frames().map(f=>f.url()));
 await page.screenshot({path:'artifacts/sms-status.png'});
 const rl = readline.createInterface({input:process.stdin});
 rl.on('line', async line => {
  if(line === 'status') {
   console.log(await frame.locator('body').innerText());
   await page.screenshot({path:'artifacts/sms-status.png'});
  }
  if(line === 'close') { rl.close(); await context.close(); }
 });
})();

