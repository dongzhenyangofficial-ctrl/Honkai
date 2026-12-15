const {app,BrowserWindow,Tray,Menu,nativeImage,ipcMain,shell,dialog,powerMonitor,powerSaveBlocker,net,Notification}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),{spawn}=require('node:child_process'),product=require('./product.cjs');
const preview=process.argv.includes('--preview');
const development=!app.isPackaged&&process.argv.includes('--dev');
let win,tray,runner=null,lastLine='等待开始',quitting=false,checking=false,starting=false,stopping=false,generation=0,settings,attempt,attention=null;
const root=process.argv.find(arg=>arg.startsWith('--app-home='))?.slice('--app-home='.length)||process.env.HONKAI_APP_HOME||(development?path.resolve(__dirname,'../.dev-data'):path.join(app.getPath('appData'),'StarRailDaily'));
if(development||preview&&process.env.HONKAI_APP_HOME)app.setPath('userData',path.join(root,'electron-preview'));
const engine=app.isPackaged?path.join(process.resourcesPath,'engine'):path.resolve(__dirname,'..');
const timing=require(path.join(engine,'src/daily-timing.cjs'));
const timingFile=day=>path.join(data,'artifacts/daily','timing-'+day+'.json');
const notifier=require('./notifications.cjs').create({Notification,open:kind=>{attention={kind,id:Date.now()};show();}});
const devVision=path.join(engine,'build/vision/vision-worker/vision-worker.exe');
const data=path.join(root,'engine'),settingsFile=path.join(root,'settings.json'),attemptFile=path.join(root,'schedule.json');
const registerWake=require('./wake-schedule.cjs').create();
let wakeError=null;
const taskPower=require('./task-power.cjs').create(powerSaveBlocker);
async function syncWake(){
 if(preview)return;
 try{await registerWake({root,executable:process.execPath,args:[...loginItemSettings(settings).args,'--scheduled-wake'],settings,attempt});wakeError=null;}
 catch(e){const message='系统唤醒安排失败：'+e.message;if(wakeError!==message)await log(message);wakeError=message;}
}
function releasePower(){taskPower.stop();}
const env=()=>({...process.env,ELECTRON_RUN_AS_NODE:'1',HONKAI_BACKGROUND:'0',HONKAI_HOME:data,HONKAI_DEV:development?'1':'0',HONKAI_SETTINGS_FILE:settingsFile,RELIC_RUNS:String(settings.runs),RELIC_DUNGEON:settings.dungeon,...(app.isPackaged?{OCR_EXE:path.join(process.resourcesPath,'vision','vision-worker.exe')}:development&&!process.env.OCR_EXE&&require('node:fs').existsSync(devVision)?{OCR_EXE:devVision}:{})});
function launch(script,args=[],extraEnv={}){return spawn(process.execPath,[path.join(engine,'scripts',script),...args],{cwd:engine,env:{...env(),...extraEnv},windowsHide:true,stdio:['ignore','pipe','pipe']});}
async function request(body){const c=await product.read(path.join(data,'artifacts/host/visible-connection.json'),null);if(!c)throw Error('浏览器尚未启动');const r=await fetch('http://127.0.0.1:'+c.port+'/task',{method:'POST',headers:{Authorization:'Bearer '+c.token,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});const result=await r.json();if(!r.ok)throw Error(result.error||('请求失败：'+r.status));return result;}
async function snapshot(){
 const today=product.gameDay(),recordDay=runner?.runDay||today,record=await product.read(path.join(data,'artifacts/daily',recordDay+'.json'),null);
 const evidence={};for(const task of ['commission','relic','activity']){
  const p=record?.[task]?.evidence;if(p&&path.resolve(p).startsWith(path.resolve(data)+path.sep)){try{evidence[task]='data:image/png;base64,'+(await fs.readFile(p)).toString('base64');}catch{}}
 }
 const clock=await product.read(path.join(data,'artifacts/daily/session.json'),null);
 const recent=await fs.readFile(path.join(root,'logs',product.day()+'.log'),'utf8').catch(()=>'');
 const times=timing.summary(await timing.read(timingFile(recordDay)),{activeId:runner?.attemptId,waiting:attempt?.day===recordDay&&!!attempt.nextAt});
 return {version:app.getVersion(),settings,day:today,recordDay,record,evidence,running:!!runner||starting||stopping,lastLine,wakeError,clock,attempt,timing:times,nextAt:product.nextAt(settings,recordDay===today?record:null,attempt),resetAt:product.resetAt(),attention,logs:recent.slice(-18000),dataDir:root,preview,development};
}
async function log(text){await fs.mkdir(path.join(root,'logs'),{recursive:true});await fs.appendFile(path.join(root,'logs',product.day()+'.log'),new Date().toISOString()+' '+text+'\n');}
async function preflight(){
 if(!net.isOnline())return '网络不可用，将在一小时后重试';
 // Browser screenshots and input use Playwright, not the Windows desktop.
 // A locked session must not reject a run or require unlocking Windows.
 const chrome=[process.env.PROGRAMFILES,process.env['PROGRAMFILES(X86)'],process.env.LOCALAPPDATA].filter(Boolean).map(p=>path.join(p,'Google/Chrome/Application/chrome.exe'));
 if(!(await Promise.all(chrome.map(p=>fs.access(p).then(()=>true,()=>false)))).some(Boolean))return '未找到 Chrome，请先安装 Google Chrome';
 return null;
}
async function defer(reason,day=product.gameDay()){lastLine=reason;attempt={...attempt,day,nextAt:Date.now()+3600000,reason};await product.write(attemptFile,attempt);await log(reason);await syncWake();}
async function start(manual=false,repeatRelic=false){
 if(preview)throw Error('预览模式不会运行游戏');if(runner||starting||stopping)return;
 const token=++generation,runDay=product.gameDay();starting=true;
 try{
 taskPower.start();
 if(attempt?.pausedDay===runDay)throw Error('今日安排已暂停，请先恢复今日安排');
 const state=await snapshot();if(!repeatRelic&&['completed','partial'].includes(state.record?.status)){lastLine=state.record.status==='partial'?'本次计划已结束，活跃不足；本日不自动补刷':'今日计划已完成';return;}
 const blocked=await preflight();if(token!==generation)return;if(blocked){await defer(blocked);return;}
 await fs.mkdir(data,{recursive:true});
 const lock=path.join(data,'artifacts/relic/runner.lock');try{const pid=Number(await fs.readFile(lock,'utf8'));try{process.kill(pid,0);throw Error('另一个任务仍在运行');}catch(e){if(e.code!=='ESRCH')throw e;}await fs.unlink(lock);}catch(e){if(e.code!=='ENOENT')throw e;}
 if(token!==generation)return;
 const attemptId=await timing.begin(timingFile(runDay),runDay,repeatRelic?'repeat':manual?'manual':'scheduled');
 if(token!==generation){await timing.finish(timingFile(runDay),attemptId,'stopped');return;}
 notifier.reset();lastLine='正在启动云星铁';await log(repeatRelic?'手动再次执行体力计划':manual?'手动恢复今日计划':'计划任务开始');
 if(token!==generation){await timing.finish(timingFile(runDay),attemptId,'stopped');return;}
 let child;
 try{child=launch('daily-cli.cjs',[],{HONKAI_RUN_DAY:runDay,HONKAI_ATTEMPT_ID:attemptId,HONKAI_REPEAT_RELIC:repeatRelic?'1':'0',HONKAI_RECHECK_BLOCKED:manual?'1':'0'});}catch(e){await timing.finish(timingFile(runDay),attemptId,'failed');notifier.send('failed');throw e;}
 child.runDay=runDay;child.attemptId=attemptId;runner=child;
 // Buffer stream fragments: one task event may be split across multiple chunks.
 const output=()=>{let buffer='';return b=>{buffer+=b.toString();const lines=buffer.split(/\r?\n/);buffer=lines.pop();for(const line of lines.filter(Boolean)){lastLine=line;log(line).catch(()=>{});try{const e=JSON.parse(line);if(e.status==='LOGIN_INPUT_REQUIRED'||['login','sms_wait','code_rejected'].includes(e.phase))notifier.send('login');else if(['needs_attention','needs_input'].includes(e.status))notifier.send('attention');}catch{}}};};
 child.stdout.on('data',output());child.stderr.on('data',output());
 child.done=new Promise(resolve=>{
  let ended=false;
  const end=async(code,error)=>{if(ended)return;ended=true;
   try{
    const record=await product.read(path.join(data,'artifacts/daily',runDay+'.json'),null);
    const outcome=child.stopRequested?'stopped':error||code!==0?'failed':['completed','partial','blocked','timed_out'].includes(record?.status)?record.status:'failed';
    await timing.finish(timingFile(runDay),attemptId,outcome);
    if(child.stopRequested)return;
    if(['completed','partial','blocked'].includes(outcome)){
     lastLine=outcome==='blocked'?'遗器背包已满，未清理资产；已检查活跃并退出游戏，本日不自动重试':outcome==='completed'?'今日三个目标已完成，游戏已退出':`本次计划已结束，活跃度 ${record.activity?.value??0}/500；本日不自动补刷`;
     attempt={...attempt,day:runDay,nextAt:null,reason:outcome};await product.write(attemptFile,attempt);await log(lastLine);
     if(outcome==='blocked')notifier.send('attention');
    }else{await defer('本次未完成：'+(error?.message||record?.failure?.error||code)+'；一小时后检查未完成阶段',runDay);notifier.send('failed');}
   }catch(e){lastLine='任务结束记录失败：'+e.message;notifier.send('failed');}
   finally{if(runner===child){runner=null;releasePower();}await syncWake();resolve();}
  };
  child.on('error',e=>{end(null,e);});child.on('exit',code=>{end(code);});
 });
 }finally{starting=false;if(!runner)releasePower();}
}
async function stop(mode='attempt'){
 if(preview)return;if(stopping)return;stopping=true;++generation;
 const child=runner,runDay=child?.runDay||product.gameDay();
 try{
 await product.write(path.join(data,'artifacts/control-stop.json'),{status:'paused',at:Date.now(),reason:mode});
 if(child){child.stopRequested=true;child.kill();await Promise.race([child.done,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('任务尚未退出，请稍后重试')),5000);child.done.finally(()=>clearTimeout(timer));})]);}
 const file=path.join(data,'artifacts/daily',runDay+'.json'),record=await product.read(file,null);if(record&&!['completed','partial'].includes(record.status)){record.status='paused';await product.write(file,record);}
 if(child){const p=launch('workflow-cli.cjs',['close']);await new Promise(resolve=>{p.on('exit',resolve);p.on('error',resolve);setTimeout(resolve,5000);});}
 if(mode==='day'){
  attempt={day:product.gameDay(),pausedDay:product.gameDay(),nextAt:null,reason:'今日暂停'};await product.write(attemptFile,attempt);lastLine='今日安排已暂停，下一游戏日恢复（上海时间 04:00）';await log(lastLine);
 }else if(mode!=='exit'||child){if(runDay===product.gameDay()&&['completed','partial'].includes(record?.status)){attempt={...attempt,day:runDay,nextAt:null,reason:record.status};await product.write(attemptFile,attempt);}else await defer(settings.enabled?'本次已停止，一小时后只检查未完成阶段':'本次已停止，定时未启用，不会自动补跑',product.gameDay());}
 }finally{stopping=false;await syncWake();}
}
async function resumeDay(){if(preview)return;attempt={...attempt,pausedDay:null,nextAt:null};await product.write(attemptFile,attempt);lastLine='已恢复今日安排';await schedule();}
async function schedule(){if(checking||runner||starting||stopping||preview)return;checking=true;try{
 const today=product.gameDay();
 // Migrate only the obsolete lock-screen delay; preserve failures and user pauses.
 if(attempt?.reason==='电脑已锁定，将在一小时后重试'){attempt={...attempt,nextAt:null,reason:null};await product.write(attemptFile,attempt);}
 const r=await product.read(path.join(data,'artifacts/daily',today+'.json'),null);
 // A supervised CLI can finish outside this process. Retire this day's stale
 // retry in memory and on disk before synchronizing its Windows wake trigger.
 if(['completed','partial','blocked'].includes(r?.status)&&attempt?.day===today&&attempt.pausedDay!==today){
  if(attempt.nextAt!==null||attempt.reason!==r.status){attempt={...attempt,nextAt:null,reason:r.status};await product.write(attemptFile,attempt);}
  lastLine=r.status==='blocked'?'遗器背包已满，未清理资产；已检查活跃并退出游戏，本日不自动重试':r.status==='completed'?'今日计划已完成':`本次计划已结束，活跃度 ${r.activity?.value??0}/500；本日不自动补刷`;
 }
 if(product.due(settings,r,attempt))await start();
 }catch(e){await defer(e.message);}finally{await syncWake();checking=false;}}
function loginItemSettings(value){
 // Electron needs the source entry point as well as --dev when launched by Windows.
 // Keep its registration separate from the installed app, and retain the data directory.
 return {openAtLogin:value.autoLaunch,path:process.execPath,
  ...(app.isPackaged?{}:{name:development?'local.startrail.daily.dev':'local.startrail.daily.source'}),
  // Pass raw argv: Electron quotes each Windows login argument itself.
  args:[...(app.isPackaged?[]:[engine,...(development?['--dev']:[])]),`--app-home=${root}`,'--tray']};
}
function show(){win.show();win.focus();}
async function setup(){
 app.setAppUserModelId('local.startrail.daily');Menu.setApplicationMenu(null);
 settings=product.settings(await product.read(settingsFile,product.defaults));attempt=await product.read(attemptFile,null);
 await syncWake();
 win=new BrowserWindow({width:1160,height:850,minWidth:960,minHeight:720,frame:false,icon:path.join(__dirname,'icon.png'),backgroundColor:'#10151f',show:!process.argv.includes('--tray'),webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',(e,url)=>{if(!url.startsWith('file:'))e.preventDefault();});
 await win.loadFile(path.join(__dirname,'ui/index.html'));
 if(development)win.webContents.on('before-input-event',(event,input)=>{if(input.type!=='keyDown')return;if(input.key==='F12'){event.preventDefault();win.webContents.toggleDevTools();}if(input.control&&input.key.toLowerCase()==='r'){event.preventDefault();win.webContents.reload();}});
 win.on('close',e=>{if(!quitting){e.preventDefault();win.hide();}});win.on('minimize',e=>{e.preventDefault();win.hide();});
 tray=new Tray(nativeImage.createFromPath(path.join(__dirname,'icon.png')));tray.setToolTip('星轨日课 · 每日自动领取');
 tray.setContextMenu(Menu.buildFromTemplate([{label:'打开星轨日课',click:show},{label:'立即执行',click:()=>start(true).catch(e=>{lastLine=e.message;})},{label:'停止本次（一小时后可补跑）',click:()=>stop().catch(e=>{lastLine=e.message;})},{label:'暂停今日安排',click:()=>stop('day').catch(e=>{lastLine=e.message;})},{label:'恢复今日安排',click:()=>resumeDay().catch(e=>{lastLine=e.message;})},{type:'separator'},{label:'退出应用',click:async()=>{quitting=true;await stop('exit');app.quit();}}]));tray.on('double-click',show);
 setInterval(schedule,30000);powerMonitor.on('resume',schedule);powerMonitor.on('unlock-screen',schedule);
 if(!preview)for(const event of ['suspend','resume','lock-screen','unlock-screen'])powerMonitor.on(event,()=>{
  log('电源事件 '+JSON.stringify({event,running:!!runner||starting,displayRequired:taskPower.active(),idle:powerMonitor.getSystemIdleState(60),onBattery:powerMonitor.isOnBatteryPower?.()??null})).catch(()=>{});
 });
 await product.cleanup(path.join(root,'logs'));await product.cleanup(path.join(data,'artifacts'));
 setInterval(()=>{if(!runner){product.cleanup(path.join(root,'logs')).catch(()=>{});product.cleanup(path.join(data,'artifacts')).catch(()=>{});}},3600000);
 setTimeout(schedule,1000);
 if(!preview){const check=()=>checkCatalog().then(r=>{if(r.error)log('副本自动检查失败，保留旧列表：'+r.error);}).catch(e=>log(e.message));check();setInterval(check,60000);powerMonitor.on('resume',check);}
 if(development)require('./dev-watch.cjs')({root:engine,ui:path.join(__dirname,'ui'),canRestart:()=>!runner&&!starting&&!stopping,
 restart:()=>{app.relaunch();app.exit(0);},onError:e=>log('开发更新暂缓：'+e.message),
 refresh:async()=>{const ready=await win.webContents.executeJavaScript("(async()=>{if(document.querySelector('#code')?.value)return false;const phone=document.querySelector('#phone')?.value;if(phone&&(typeof last==='undefined'||phone!==last?.settings?.phone))return false;if(typeof saveQueue!=='undefined')await saveQueue;return true;})()");if(ready)win.webContents.reload();return ready;}});

}
if(!app.requestSingleInstanceLock())app.quit();else{
 app.on('before-quit',()=>{quitting=true;});
 app.on('second-instance',(event,argv)=>{if(argv.includes('--scheduled-wake')){schedule();return;}if(win)show();});app.on('window-all-closed',()=>{});
 app.whenReady().then(setup).catch(e=>{dialog.showErrorBox('启动失败',e.message);app.quit();});
}
ipcMain.handle('snapshot',()=>snapshot());
let settingsQueue=Promise.resolve();
ipcMain.handle('settings',(e,v)=>{const pending=settingsQueue.catch(()=>{}).then(async()=>{
 const next=product.settings(v),previous=settings;
 await product.write(settingsFile,next);
 try{if(!preview&&next.autoLaunch!==previous.autoLaunch)app.setLoginItemSettings(loginItemSettings(next));}
 catch(error){await product.write(settingsFile,previous);throw error;}
 settings=next;await syncWake();await schedule();return settings;
});settingsQueue=pending;return pending;});
ipcMain.handle('start',()=>start(true));ipcMain.handle('stop',()=>stop());
ipcMain.handle('pause-day',()=>stop('day'));ipcMain.handle('resume-day',()=>resumeDay());
ipcMain.handle('repeat-relic',async()=>{
 if(preview)throw Error('预览模式不会运行游戏');if(runner||starting||stopping)throw Error('请等待当前任务结束');
 const state=await snapshot();if(state.record?.relic?.status!=='completed')throw Error('请先完成当前体力计划');
 const result=await dialog.showMessageBox(win,{type:'question',message:'再次执行体力计划？',detail:`将按当前设置重新刷取 ${settings.dungeon}，会再次消耗体力。普通恢复不会重复已完成的刷取。`,buttons:['取消','再次刷取'],defaultId:0,cancelId:0});
 if(result.response===1)await start(true,true);
});
ipcMain.handle('login-input',async(e,v)=>{if(!v||!['phone','code'].includes(v.kind)||!new RegExp(v.kind==='phone'?'^1[0-9]{10}$':'^[0-9]{6}$').test(v.value))throw Error('输入格式不正确');return request({action:'login_input',[v.kind]:v.value});});
ipcMain.handle('open-logs',()=>shell.openPath(path.join(root,'logs')));
ipcMain.handle('update',async()=>{if(runner)throw Error('请先停止任务再更新');const result=await dialog.showOpenDialog(win,{title:'选择新版星轨日课安装包',filters:[{name:'安装包',extensions:['exe']}],properties:['openFile']});if(result.canceled)return;const confirm=await dialog.showMessageBox(win,{type:'question',message:'运行所选安装包并退出应用？',detail:'配置、登录会话和任务记录保存在用户数据目录，不会因覆盖安装丢失。',buttons:['取消','安装更新'],defaultId:0});if(confirm.response===1){const error=await shell.openPath(result.filePaths[0]);if(error)throw Error(error);quitting=true;app.quit();}});

ipcMain.handle('window-control',(e,action)=>{if(e.sender!==win.webContents)return;if(action==='minimize')win.hide();else if(action==='maximize'){win.isMaximized()?win.unmaximize():win.maximize();}else if(action==='close')win.close();});

const catalog=require('./catalog.cjs');
const catalogDefault=app.isPackaged?path.join(process.resourcesPath,'config/relic-dungeons.json'):path.join(engine,'config/relic-dungeons.json');
const catalogFile=app.isPackaged||process.env.HONKAI_APP_HOME?path.join(root,'config/relic-dungeons.json'):catalogDefault;
ipcMain.handle('catalog',()=>catalog.load(catalogFile,catalogDefault));
ipcMain.handle('open-catalog',async()=>{await catalog.load(catalogFile,catalogDefault);shell.showItemInFolder(catalogFile);});

const checkCatalog=require('./catalog-update.cjs').create({file:catalogFile,defaults:catalogDefault,stateFile:path.join(root,'catalog-update.json')});
