const { chromium } = require('playwright');
const readline = require('node:readline');
(async () => {
 const context = await chromium.launchPersistentContext('.browser-workflow', { channel: 'chrome', headless: false, viewport: { width: 1440, height: 900 } });
 const page = context.pages()[0] || await context.newPage();
 const rl = readline.createInterface({input:process.stdin});
 async function status() {
  for(const f of page.frames()) console.log('FRAME',f.url(),await f.locator('body').innerText().catch(()=>''));
  await page.screenshot({path:'artifacts/current.png'});
 }
 rl.on('line', async line => {
  try {
   const command=JSON.parse(line);
   if(command.action==='status') await status();
   if(command.action==='click') {
    const f=command.frame ? page.frames().find(f=>f.url().includes(command.frame)) : page;
    await f.getByText(command.text,{exact:true}).click();
    await page.waitForTimeout(3000); await status();
   }
  } catch(e) {console.error(e.message);}
 });
 await page.goto('https://sr.mihoyo.com/cloud/', { waitUntil: 'domcontentloaded' });
 await page.getByText('开始游戏', {exact:true}).click({timeout:5000}).catch(()=>{});
 const frame = page.frameLocator('iframe[src*="user.mihoyo.com"]');
 await frame.getByText('短信登录', {exact:true}).waitFor({state:'visible'});
 await frame.getByPlaceholder('手机号', {exact:true}).fill(process.env.HONKAI_PHONE);
 await frame.getByPlaceholder('验证码', {exact:true}).fill(process.env.HONKAI_CODE);
 await frame.locator('label.el-checkbox').click();
 await frame.getByText('登录',{exact:true}).click();
 await page.waitForTimeout(5000);
 await status();
})();
