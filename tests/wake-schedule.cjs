const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const wake=require('../app/wake-schedule.cjs'),product=require('../app/product.cjs'),{fixture}=require('./schedule-settings.cjs');
(async()=>{
 const powerCalls=[],held=new Set(),power=require('../app/task-power.cjs').create({start:type=>{powerCalls.push(type);held.add(7);return 7;},stop:id=>held.delete(id),isStarted:id=>held.has(id)});
 power.start();power.start();assert.deepEqual(powerCalls,['prevent-display-sleep']);assert.equal(power.active(),true);power.stop();power.stop();assert.equal(power.active(),false);assert.equal(held.size,0);
 assert.match(wake.errorText({killed:true,message:'encoded private command'}),/超时/);
 assert.equal(wake.errorText({code:'ENOENT',message:'encoded private command'}),'Windows 任务注册失败：ENOENT');
 const now=new Date('2026-10-06T01:00:00Z'),input={root:"C:\\用户\\O'Brien",executable:'C:\\Program Files\\App.exe',args:['--app-home=C:\\用户\\O\'Brien','--tray','--scheduled-wake'],settings:{...product.defaults,enabled:true,time:'09:05'},attempt:{day:product.gameDay(now),nextAt:+now+3600000},now};
 const p=wake.plan(input),source=wake.script(p);assert.match(source,/WakeToRun=\$true/);assert.match(source,/StartWhenAvailable=\$true/);assert.match(source,/09:05:00\+08:00/);assert.match(source,/2026-10-06T02:00:00.000Z/);const encoded=source.match(/-EncodedCommand ([A-Za-z0-9+/=]+)/)[1];const launch=Buffer.from(encoded,'base64').toString('utf16le');assert.match(launch,/O''Brien/);assert.match(launch,/Start-Process/);assert.match(launch,/-WindowStyle Hidden/);assert.match(source,/LogonType=3/);assert.match(source,/RunLevel=0/);
 const spaceArgs=['C:\\Program Files\\星轨\\','--app-home=C:\\用户 目录\\data','--tray'];
 const spaceSource=wake.script(wake.plan({...input,args:spaceArgs}));
 const spaceLaunch=Buffer.from(spaceSource.match(/-EncodedCommand ([A-Za-z0-9+/=]+)/)[1],'base64').toString('utf16le');
 assert(spaceLaunch.includes('"C:\\Program Files\\星轨\\\\" "--app-home=C:\\用户 目录\\data" "--tray"'),'wake serializes raw args and escapes trailing backslash');
 assert.equal(wake.plan({...input,attempt:{...input.attempt,pausedDay:product.gameDay(now)}}).retry,null);
 assert.equal(wake.plan({...input,attempt:{...input.attempt,day:'2026-10-05'}}).retry,null);
 assert.match(wake.script({...p,enabled:false}),/DeleteTask/);
 const calls=[];let fail=true;const sync=wake.create({platform:'win32',execute:async s=>{calls.push(s);if(fail){fail=false;throw Error('denied');}}});
 await assert.rejects(sync(input),/denied/);await sync(input);await sync(input);assert.equal(calls.length,2);await sync({...input,settings:{...input.settings,enabled:false}});assert.equal(calls.length,3);
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'wake-regression-'));
 try{
  const f=await fixture(home);f.electron.powerMonitor.getSystemIdleState=()=> 'locked';
  await f.run('settings={...settings,enabled:true,time:"04:00"};attempt={day:product.gameDay(),nextAt:Date.now()+3600000,reason:"电脑已锁定，将在一小时后重试"}');
  await f.run('schedule()');assert.equal(f.launches.length,1,'legacy lock cooldown clears and locked browser task starts');assert.equal(f.blocks.size,1);
  await f.run('schedule()');assert.equal(f.launches.length,1,'resume cannot duplicate a running task');
  const child=f.launches[0].child;child.emit('exit',1);await child.done;assert.equal(f.blocks.size,0);await f.run('schedule()');assert.equal(f.launches.length,1,'real failure cooldown preserved');
  assert(f.wakeCalls.at(-1).attempt.nextAt>Date.now(),'retry wake scheduled');
  await f.handlers.settings(null,{...product.defaults,enabled:false});assert.equal(f.wakeCalls.at(-1).settings.enabled,false);
  await f.handlers.start();assert.equal(f.launches.length,2,'manual start works while locked');await f.handlers.stop();assert.equal(f.blocks.size,0);
  const paused=await fixture(path.join(home,'paused'));await paused.run('settings={...settings,enabled:true,time:"04:00"};attempt={pausedDay:product.gameDay(),reason:"电脑已锁定，将在一小时后重试"}');await paused.run('schedule()');assert.equal(paused.launches.length,0);
  const preview=await fixture(path.join(home,'preview'),{preview:true});assert.equal(preview.wakeCalls.length,0);
 }finally{await fs.rm(home,{recursive:true,force:true});}
 console.log('PASS wake scheduling: Windows script, Shanghai timezone, retry/disable, concise registration failures, lock migration, manual locked start, display/system power lifecycle, pause and preview');
})().catch(e=>{console.error(e);process.exitCode=1;});
