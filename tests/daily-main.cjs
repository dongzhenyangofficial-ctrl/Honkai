const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {fixture}=require('./schedule-settings.cjs'),p=require('../app/product.cjs');
(async()=>{
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'daily-main-'));
 try{
  let f=await fixture(home),s={...p.defaults,time:'04:00'};
  f.failLogin();const saves=await Promise.allSettled([f.handlers.settings(null,{...s,autoLaunch:true}),f.handlers.settings(null,{...s,runs:5})]);assert.equal(saves[0].status,'rejected');assert.equal(saves[1].status,'fulfilled');assert.equal((await f.handlers.snapshot()).settings.runs,5);assert.equal((await p.read(path.join(home,'settings.json'))).runs,5);
  f=await fixture(home);const file=path.join(home,'engine/artifacts/daily',p.gameDay()+'.json');
  await p.write(file,{date:p.gameDay(),status:'failed',commission:{status:'completed'},relic:{status:'completed',threshold:161,evidence:'proof'},activity:{status:'failed'}});
  await f.handlers.start();let child=f.launches[0].child;assert.equal(f.launches[0].options.env.HONKAI_REPEAT_RELIC,'0');
  child.stdout.emit('data',Buffer.from('{"task":"login","status":"LOGIN_'));child.stdout.emit('data',Buffer.from('INPUT_REQUIRED"}\n'));child.stdout.emit('data',Buffer.from('{"status":"LOGIN_INPUT_REQUIRED"}\n'));assert.equal(f.notices.length,1);
  f.notices[0].emit('click');assert.equal(f.window.shown,true);assert.equal((await f.handlers.snapshot()).attention.kind,'login');
  await f.handlers.stop();let snapshot=await f.handlers.snapshot();assert.equal(snapshot.running,false);assert.equal(snapshot.timing.last.status,'stopped');assert.equal(snapshot.record.status,'paused');assert.equal(snapshot.record.relic.threshold,161);assert(snapshot.attempt.nextAt>Date.now());
  await f.handlers['pause-day']();snapshot=await f.handlers.snapshot();assert.equal(snapshot.attempt.pausedDay,p.gameDay());assert.equal(snapshot.attempt.nextAt,null);
  f=await fixture(home);await f.handlers.settings(null,{...s,enabled:true});assert.equal(f.launches.length,0,'paused day survives application restart and saving settings');await assert.rejects(f.handlers.start(),/已暂停/);
  await f.handlers['resume-day']();assert.equal(f.launches.length,1);child=f.launches[0].child;
  await p.write(file,{date:p.gameDay(),status:'partial',relic:{status:'completed'},activity:{status:'partial',value:300}});child.emit('exit',0);await child.done;snapshot=await f.handlers.snapshot();assert.equal(snapshot.attempt.nextAt,null);assert.match(snapshot.lastLine,/不自动补刷/);assert.equal(snapshot.timing.last.status,'partial');await f.run('schedule()');await f.handlers.start();assert.equal(f.launches.length,1);
  await f.handlers['repeat-relic']();assert.equal(f.launches.length,1,'cancel repeat confirmation is inert');f.confirm(1);await f.handlers['repeat-relic']();assert.equal(f.launches[1].options.env.HONKAI_REPEAT_RELIC,'1');await f.handlers.stop();
  // Stopping during preflight invalidates that launch; it must never spawn afterwards.
  const race=await fixture(path.join(home,'race'));race.run('let releasePreflight;preflight=()=>new Promise(resolve=>{releasePreflight=resolve;})');const starting=race.handlers.start();while(!race.run('typeof releasePreflight==="function"'))await new Promise(setImmediate);await race.handlers['pause-day']();race.run('releasePreflight(null)');await starting;assert.equal(race.launches.length,0);
  const failed=await fixture(path.join(home,'failed'));await failed.handlers.start();const bad=failed.launches[0].child;bad.emit('exit',1);await bad.done;assert.equal(failed.notices.length,1);assert.equal((await failed.handlers.snapshot()).timing.last.status,'failed');
  const preview=await fixture(path.join(home,'preview'),{preview:true});await preview.handlers['pause-day']();await preview.handlers['resume-day']();await assert.rejects(preview.handlers['repeat-relic'](),/预览模式/);assert.equal(preview.launches.length,0);
  console.log('PASS main integration: serialized failed saves, stop/finish persistence, pause/reopen/resume, partial no retry, repeat confirmation, stop/preflight race, streamed notification dedupe/click, failure timing, preview isolation');
 }finally{await fs.rm(home,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
