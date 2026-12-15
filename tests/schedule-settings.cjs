// Run the real main-process IPC and scheduler against isolated files and fake OS/game APIs.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const product=require('../app/product.cjs');
async function fixture(home,{preview=false,packaged=false,tray=false}={}){
 const handlers={},loginItems=[],launches=[],timers=[],notices=[],wakeCalls=[],blocks=new Set(),events=new EventEmitter();let window,failLogin=false,confirmation=0;
 class Window extends EventEmitter{constructor(options){super();this.options=options;window=this;this.webContents=new EventEmitter();this.webContents.setWindowOpenHandler=()=>{};}async loadFile(){}show(){this.shown=true;}focus(){}}
 const app={isPackaged:packaged,setPath(){},getPath:()=>home,getVersion:()=> 'test',setAppUserModelId(){},requestSingleInstanceLock:()=>false,quit(){},
  setLoginItemSettings(value){if(failLogin)throw Error('registration failed');loginItems.push(JSON.parse(JSON.stringify(value)));}};
 class Notification extends EventEmitter{static isSupported(){return true;}constructor(o){super();this.options=o;notices.push(this);}show(){}}
 const electron={app,Notification,BrowserWindow:Window,Tray:class extends EventEmitter{setToolTip(){}setContextMenu(){}},Menu:{setApplicationMenu(){},buildFromTemplate:x=>x},nativeImage:{createFromPath(){}},ipcMain:{handle:(name,fn)=>handlers[name]=fn},shell:{},dialog:{showMessageBox:async()=>({response:confirmation})},powerMonitor:events,net:{isOnline:()=>true}};
 electron.powerMonitor.getSystemIdleState=()=> 'active';
 electron.powerSaveBlocker={start:type=>{assert.equal(type,'prevent-display-sleep');blocks.add(1);return 1;},stop:id=>blocks.delete(id),isStarted:id=>blocks.has(id)};
 const requireMock=name=>name==='./wake-schedule.cjs'?{create:()=>async value=>wakeCalls.push(JSON.parse(JSON.stringify(value)))}:name.endsWith('engine'+path.sep+'src'+path.sep+'daily-timing.cjs')?require('../src/daily-timing.cjs'):name==='electron'?electron:name==='node:child_process'?{spawn:(exe,args,options)=>{const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.kill=()=>{queueMicrotask(()=>child.emit('exit',null));return true;};if(args.includes('close'))queueMicrotask(()=>child.emit('exit',0));launches.push({exe,args,options,child});return child;}}:name==='node:fs/promises'?{...fs,access:file=>String(file).endsWith('chrome.exe')?Promise.resolve():fs.access(file)}:name==='./dev-watch.cjs'?()=>()=>{}:name==='./catalog-update.cjs'?{create:()=>async()=>({})}:name.startsWith('./')?require('../app/'+name.slice(2)):require(name);
 const context=vm.createContext({require:requireMock,__dirname:path.resolve('app'),process:{argv:['electron','.',...(!packaged?['--dev']:[]),...(preview?['--preview']:[]),...(tray?['--tray']:[]),'--app-home='+home],env:{PROGRAMFILES:'C:\\Fixture'},execPath:'C:\\Program Files\\Electron\\electron.exe',resourcesPath:path.resolve('.'),kill(){throw Object.assign(Error(),{code:'ESRCH'});}},console,Buffer,Date,clearTimeout(){},setInterval:(fn,ms)=>timers.push({fn,ms}),setTimeout:(fn,ms)=>timers.push({fn,ms})});
 vm.runInContext(await fs.readFile(path.resolve('app/main.cjs'),'utf8'),context);
 await vm.runInContext('setup()',context);
 return {handlers,loginItems,launches,timers,events,window,notices,wakeCalls,blocks,electron,confirm:value=>{confirmation=value;},failLogin:()=>{failLogin=true;},run:source=>vm.runInContext(source,context)};
}
module.exports={fixture};
if(require.main===module)(async()=>{
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'daily-schedule-'));
 try{
  let f=await fixture(home),s={...product.defaults,time:'04:00',runs:3,dungeon:'观火之径'};
  await f.run('schedule()');assert.equal(f.launches.length,0);
  await f.handlers.settings(null,{...s,enabled:true,autoLaunch:true});
  assert.equal(f.launches.length,1,'enabling an overdue schedule starts the real daily entry point');
  assert.equal(path.basename(f.launches[0].args[0]),'daily-cli.cjs');
  assert.equal(f.launches[0].options.env.HONKAI_BACKGROUND,'0');assert.equal(f.launches[0].options.env.RELIC_RUNS,'3');assert.equal(f.launches[0].options.env.RELIC_DUNGEON,'观火之径');
  assert.equal(f.launches[0].options.env.HONKAI_SETTINGS_FILE,path.join(home,'settings.json'));
  assert.equal(f.launches[0].options.env.HONKAI_HOME,path.join(home,'engine'));assert.equal(f.launches[0].options.env.HONKAI_DEV,'1');
  assert.deepEqual(f.loginItems[0],{openAtLogin:true,path:'C:\\Program Files\\Electron\\electron.exe',name:'local.startrail.daily.dev',args:[path.resolve('.'),'--dev',`--app-home=${home}`,'--tray']});
  await f.run('schedule()');assert.equal(f.launches.length,1,'running tasks are not duplicated');
  f=await fixture(home,{tray:true});assert.equal(f.window.options.show,false,'Windows login opens hidden');
  assert.equal((await f.handlers.snapshot()).settings.autoLaunch,true);assert.equal(f.loginItems.length,0,'opening does not rewrite OS preferences');
  await f.timers.find(t=>t.ms===1000).fn();assert.equal(f.launches.length,1,'restart reads saved enabled setting');
  await f.handlers.settings(null,s);assert.equal(f.loginItems[0].openAtLogin,false);
  f.run('runner=null');await f.run('schedule()');assert.equal(f.launches.length,1,'disabling prevents further launches');
  f=await fixture(home);await f.run('schedule()');assert.equal(f.launches.length,0,'disabled persists after restart');
  f.failLogin();await assert.rejects(f.handlers.settings(null,{...s,autoLaunch:true}),/registration failed/);
  assert.equal((await product.read(path.join(home,'settings.json'))).autoLaunch,false);assert.equal((await f.handlers.snapshot()).settings.autoLaunch,false);
  const preview=await fixture(path.join(home,'preview'),{preview:true});await preview.handlers.settings(null,{...s,enabled:true,autoLaunch:true});
  await preview.run('schedule()');assert.equal(preview.launches.length,0);assert.equal(preview.loginItems.length,0);
  await assert.rejects(preview.handlers.start(),/预览模式/);
  const installed=await fixture(path.join(home,'installed'),{packaged:true});await installed.handlers.settings(null,{...s,autoLaunch:true});
  assert.equal(installed.loginItems[0].name,undefined);assert.deepEqual(installed.loginItems[0].args,[`--app-home=${path.join(home,'installed')}`,'--tray']);
  await installed.handlers.settings(null,s);assert.equal(installed.loginItems[1].openAtLogin,false);
  const guarded=await fixture(path.join(home,'guarded'));await guarded.run('settings={...settings,enabled:true,time:"04:00"};attempt={day:product.gameDay(),nextAt:Date.now()+3600000}');
  await guarded.run('schedule()');assert.equal(guarded.launches.length,0,'retry delay is respected');
  await guarded.run('attempt=null');await product.write(path.join(home,'guarded/engine/artifacts/daily',product.gameDay()+'.json'),{status:'completed'});
  await guarded.run('schedule()');assert.equal(guarded.launches.length,0,'completed day is not rerun');
  assert.equal(guarded.events.listenerCount('resume')>=1,true);assert.equal(guarded.events.listenerCount('unlock-screen'),2);assert(guarded.timers.some(t=>t.ms===30000));
  console.log('PASS scheduling settings: real IPC/file persistence, dev scheduler and execution config, restart/tray, enable/disable, login registration mock and rollback, preview isolation, completed/retry guards');
 }finally{await fs.rm(home,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
