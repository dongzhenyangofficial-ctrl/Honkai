const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {TaskQueue}=require('../src/task-queue.cjs');
(async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'honkai-clock-'));process.env.DAILY_CLOCK_FILE=path.join(dir,'session.json');
 const realSet=global.setTimeout,realClear=global.clearTimeout,realNow=Date.now;let callback,delay,closed=0,cleared=[],now=1800000000000;
 Date.now=()=>now;
 global.setTimeout=(fn,ms)=>{callback=fn;delay=ms;return 1;};global.clearTimeout=id=>cleared.push(id);
 try{const clock=require('../src/daily-clock.cjs'),queue=new TaskQueue();
 const adapter={queueDailyTimeout:fn=>queue.run(fn),page:{context:()=>({close:async()=>{closed++;}})}};
 const read=async()=>JSON.parse(await fs.readFile(process.env.DAILY_CLOCK_FILE,'utf8'));
 const proof={verified:true,screenshot:'home.png',freeMinutes:80};
 await clock.begin(adapter);await clock.observe(adapter,{screens:[{name:'queue'}]});assert.equal(callback,undefined);
 await clock.observe(adapter,{screens:[{name:'world'}]});assert.equal(delay,1200000);
 await clock.begin(adapter);assert.equal(cleared.at(-1),1);assert.equal((await read()).status,'waiting_for_world');
 const previous=callback;let release,exits=0;
 const running=queue.run(()=>new Promise(resolve=>{release=resolve;}));
 await clock.arm(adapter,now,now+100,{exit:async()=>{exits++;assert.equal(closed,0);return proof;}});
 assert.notEqual(callback,previous);assert.equal(delay,100);
 now+=100;
 const cleanup=callback();
 assert.throws(()=>clock.check(adapter),/DAILY_20_MINUTE_TIMEOUT/);
 assert.equal(exits,0,'cleanup waits for the in-flight task');
 assert.equal((await read()).status,'running');
 release();await running;await cleanup;
 assert.equal(exits,1);assert.equal(closed,0);
 assert.equal((await read()).status,'timed_out');assert.deepEqual((await read()).exit,proof);

 await clock.begin(adapter);clock.check(adapter);
 await clock.arm(adapter,now,now+100,{exit:async()=>{throw Error('CLOUD_EXIT_MENU_UNAVAILABLE');}});
 now+=100;await callback();
 assert.equal(closed,0);assert.equal((await read()).exitError,'CLOUD_EXIT_MENU_UNAVAILABLE');
 assert.equal((await read()).exit,undefined);

 await clock.begin(adapter);
 await assert.rejects(clock.finish(adapter,{exitCloud:async()=>{throw Error('CLOUD_EXIT_NOT_VERIFIED');}}),/CLOUD_EXIT_NOT_VERIFIED/);
 assert.equal(closed,0);assert.equal((await read()).status,'waiting_for_world');
 await clock.finish(adapter,{exitCloud:async()=>proof});await callback();
 assert.equal(closed,1);assert.deepEqual((await read()).exit,proof);
 console.log('PASS daily clock: queue unbounded, world arms 20 minutes, expiry gates input and queues verified cleanup, failed exit leaves host available');
 }finally{Date.now=realNow;global.setTimeout=realSet;global.clearTimeout=realClear;await fs.rm(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
