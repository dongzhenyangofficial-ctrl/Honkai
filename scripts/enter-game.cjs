const { chromium } = require('playwright');
const readline = require('node:readline');
(async () => {
 const context = await chromium.launchPersistentContext('.browser-workflow', {channel:'chrome',headless:false,viewport:{width:1440,height:900}});
 const page = context.pages()[0] || await context.newPage();
 async function status() {console.log(await page.locator('body').innerText()); await page.screenshot({path:'artifacts/current.png'});}
 const rl=readline.createInterface({input:process.stdin});
 rl.on('line',async line=>{try {const c=JSON.parse(line);if(c.action==='click') await page.getByText(c.text,{exact:true}).click();await page.waitForTimeout(2000);await status();}catch(e){console.error(e.message);}});
 await page.goto('https://sr.mihoyo.com/cloud/',{waitUntil:'domcontentloaded'});
 const enter=page.getByText('进入游戏',{exact:true});
 await enter.waitFor({state:'visible',timeout:30000});
 const ack=page.getByText('我知道了',{exact:true});
 if(await ack.isVisible()) await ack.click();
 await enter.click();
 await page.waitForTimeout(4000); await status();
})();
