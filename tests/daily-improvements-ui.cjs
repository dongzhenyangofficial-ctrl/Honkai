// Isolated source app: scheduling stays disabled, no game task is triggered.
const {_electron}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const p=require('../app/product.cjs'),timing=require('../src/daily-timing.cjs');
(async()=>{
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'daily-improvements-ui-'));let app;const errors=[];
 async function open(){const env={...process.env,HONKAI_APP_HOME:home};delete env.ELECTRON_RUN_AS_NODE;app=await _electron.launch({args:['.','--dev'],env});const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.waitForFunction(()=>document.querySelector('#date').textContent.includes('04:00'));assert.equal((await page.evaluate(()=>window.dailyApp.snapshot())).settings.enabled,false);return page;}
 async function saved(page){await page.waitForFunction(()=>document.querySelector('#settings-status').textContent==='已自动保存');}
 try{
  await p.write(path.join(home,'settings.json'),{...p.defaults,enabled:false,autoLaunch:false});
  let page=await open();assert.match(await page.locator('#timing-summary').innerText(),/未记录/);
  await page.locator('#pause-day').click();await page.waitForFunction(()=>!document.querySelector('#resume-day').hidden);assert.equal(await page.locator('#start').isDisabled(),true);assert.match(await page.locator('#next').innerText(),/今日已暂停/);
  await app.close();app=null;page=await open();assert.equal(await page.locator('#resume-day').isVisible(),true);await page.locator('#resume-day').click();await page.waitForFunction(()=>document.querySelector('#resume-day').hidden);assert.equal((await page.evaluate(()=>window.dailyApp.snapshot())).running,false);
  // Intercept only the isolated app's IPC to exercise delayed failures and queued edits.
  await app.evaluate(({ipcMain,app})=>{app.setLoginItemSettings=()=>{throw Error('test must not write OS startup settings');};const original=ipcMain._invokeHandlers.get('settings');ipcMain.removeHandler('settings');globalThis.testSaveMode='ok';ipcMain.handle('settings',async(e,v)=>{const mode=globalThis.testSaveMode;globalThis.testSaveMode='ok';if(mode==='delayed'){await new Promise(resolve=>{globalThis.releaseTestSave=resolve;});throw Error('模拟保存失败');}if(mode==='fail')throw Error('模拟保存失败');return original(e,v);});});
  await page.selectOption('#runs','2');await saved(page);
  await app.evaluate(()=>{globalThis.testSaveMode='fail';});await page.selectOption('#runs','3');await page.waitForFunction(()=>document.querySelector('#settings-status').textContent.includes('已恢复实际生效'));assert.equal(await page.inputValue('#runs'),'2');assert.equal((await page.evaluate(()=>window.dailyApp.snapshot())).settings.runs,2);
  await app.evaluate(()=>{globalThis.testSaveMode='delayed';globalThis.releaseTestSave=null;});await page.selectOption('#runs','3');
  while(!await app.evaluate(()=>typeof globalThis.releaseTestSave==='function'))await new Promise(r=>setTimeout(r,20));
  await page.selectOption('#runs','4');await app.evaluate(()=>globalThis.releaseTestSave());await saved(page);assert.equal(await page.inputValue('#runs'),'4');assert.equal((await page.evaluate(()=>window.dailyApp.snapshot())).settings.runs,4);
  await app.evaluate(()=>{globalThis.testSaveMode='delayed';globalThis.releaseTestSave=null;});await page.selectOption('#runs','5');while(!await app.evaluate(()=>typeof globalThis.releaseTestSave==='function'))await new Promise(r=>setTimeout(r,20));
  await page.locator('#time').evaluate(e=>{e.value='11:30';e.dispatchEvent(new Event('input',{bubbles:true}));});await app.evaluate(()=>globalThis.releaseTestSave());await page.evaluate(()=>saveQueue.catch(()=>{}));assert.equal(await page.inputValue('#time'),'11:30');assert.match(await page.locator('#settings-status').innerText(),/尚未保存/);await page.click('#retry-save');await saved(page);
  const day=p.gameDay(),file=path.join(home,'engine/artifacts/daily',day+'.json'),times=path.join(home,'engine/artifacts/daily','timing-'+day+'.json'),now=Date.now();
  const a=await timing.begin(times,day,'scheduled',now-120000);await timing.stage(times,a,'relic',now-110000);await timing.finish(times,a,'failed',now-90000);
  const b=await timing.begin(times,day,'scheduled',now-30000);await timing.stage(times,b,'activity',now-20000);await timing.finish(times,b,'partial',now-10000);
  await p.write(file,{date:day,status:'partial',commission:{status:'completed'},relic:{status:'completed',stamina:20,threshold:40},activity:{status:'partial',value:300}});
  await page.waitForFunction(()=>document.querySelector('#timing-summary').textContent.includes('2 次尝试'));assert.match(await page.locator('#timing-summary').innerText(),/今日累计0 分 50 秒/);assert.match(await page.locator('#timing-wait').innerText(),/重试间隔\s*1 分 0 秒/);assert.match(await page.locator('#next').innerText(),/不自动补刷/);assert.equal(await page.locator('#repeat-relic').isVisible(),true);
  await fs.mkdir(path.resolve('artifacts/daily-improvements'),{recursive:true});await page.locator('#timing-summary').scrollIntoViewIfNeeded();
  await app.close();app=null;page=await open();assert.match(await page.locator('#timing-summary').innerText(),/2 次尝试/);assert.match(await page.locator('#current').innerText(),/不自动补刷/);assert.equal(await page.inputValue('#runs'),'5');assert.equal(await page.inputValue('#time'),'11:30');assert.deepEqual(errors,[]);await page.locator('#timing-summary').scrollIntoViewIfNeeded();await page.screenshot({path:path.resolve('artifacts/daily-improvements/timing-ui.png')});
  console.log('PASS real Electron: isolated pause/resume/reopen, save failure rollback and concurrent/new input protection, timing totals and stages/reopen, partial text; no game task or OS startup changes');
 }finally{if(app)await app.close();await fs.rm(home,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
