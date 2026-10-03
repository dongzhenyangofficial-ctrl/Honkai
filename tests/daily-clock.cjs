const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
(async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'honkai-clock-'));process.env.DAILY_CLOCK_FILE=path.join(dir,'session.json');
 const realSet=global.setTimeout,realClear=global.clearTimeout;let callback,delay,closed=0,cleared=[];
 global.setTimeout=(fn,ms)=>{callback=fn;delay=ms;return 1;};global.clearTimeout=id=>cleared.push(id);
 try{const clock=require('../src/daily-clock.cjs'),adapter={page:{context:()=>({close:async()=>{closed++;}})}};
 await clock.begin();await clock.observe(adapter,{screens:[{name:'queue'}]});assert.equal(callback,undefined);
 await clock.observe(adapter,{screens:[{name:'world'}]});assert.equal(delay,1200000);
 await clock.begin();assert.equal(cleared.at(-1),1);assert.equal(JSON.parse(await fs.readFile(process.env.DAILY_CLOCK_FILE)).status,'waiting_for_world');
 const previous=callback;await clock.observe(adapter,{screens:[{name:'world'}]});assert.notEqual(callback,previous);assert.equal(delay,1200000);
 await callback();assert.equal(closed,1);assert.equal(JSON.parse(await fs.readFile(process.env.DAILY_CLOCK_FILE)).status,'timed_out');
 await clock.begin();await clock.finish(adapter);await callback();assert.equal(closed,2);console.log('PASS daily clock: queue unbounded, world arms 20 minutes, timeout/completion closes session');
 }finally{global.setTimeout=realSet;global.clearTimeout=realClear;await fs.rm(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
