// Real Electron UI and persistence; preview prevents game launches and OS registration.
const {_electron}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
(async()=>{
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'daily-toggle-ui-'));let app;const errors=[];
 async function open(tray=false){
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.HONKAI_APP_HOME;
  app=await _electron.launch({args:['.','--dev','--preview','--app-home='+home,...(tray?['--tray']:[])],env});const page=await app.firstWindow();
  page.on('pageerror',e=>errors.push(e.message));await page.waitForFunction(()=>document.querySelector('#date').textContent.includes(' / '));
  await app.evaluate(({app})=>{app.setLoginItemSettings=()=>{throw Error('preview must never change Windows login settings');};});
  return page;
 }
 async function verify(page,value){for(const id of ['enabled','autoLaunch']){assert.equal(await page.locator('#'+id).isEnabled(),true);assert.equal(await page.locator('#'+id).isChecked(),value);}const s=await page.evaluate(()=>window.dailyApp.snapshot());assert.equal(s.settings.enabled,value);assert.equal(s.settings.autoLaunch,value);assert.equal(s.running,false);assert.equal(await page.locator('#start').isDisabled(),true);const saved=JSON.parse(await fs.readFile(path.join(home,'settings.json'),'utf8'));assert.equal(saved.enabled,value);assert.equal(saved.autoLaunch,value);}
 try{
  let page=await open();
  for(const id of ['enabled','autoLaunch']){await page.locator('label').filter({has:page.locator('#'+id)}).click();await page.waitForFunction(()=>document.querySelector('#settings-status').textContent==='已自动保存');}
  await verify(page,true);await page.reload();await page.waitForFunction(()=>document.querySelector('#enabled').checked);await verify(page,true);
  await fs.mkdir(path.resolve('artifacts/checkbox-fix'),{recursive:true});await page.screenshot({path:path.resolve('artifacts/checkbox-fix/toggles-enabled.png')});
  await app.close();app=null;page=await open(true);await verify(page,true);
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
  for(const id of ['enabled','autoLaunch']){await page.locator('#'+id).uncheck();await page.waitForFunction(()=>document.querySelector('#settings-status').textContent==='已自动保存');}
  await verify(page,false);await page.reload();await page.waitForFunction(()=>document.querySelector('#date').textContent.includes(' / '));await verify(page,false);
  await page.screenshot({path:path.resolve('artifacts/checkbox-fix/toggles-disabled.png')});
  await app.close();app=null;page=await open();await verify(page,false);assert.deepEqual(errors,[]);
  console.log('PASS real Electron dev UI in preview: both label clicks and unchecks, IPC and disk persistence, reload/reopen in both states, --app-home and hidden --tray startup, no OS registration or game');
 }finally{if(app)await app.close();await fs.rm(home,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
