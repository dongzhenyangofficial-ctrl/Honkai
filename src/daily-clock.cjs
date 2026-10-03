const fs=require('node:fs/promises'),path=require('node:path');
let enabled=false,startedAt=null,timer=null;
const file=process.env.DAILY_CLOCK_FILE||path.join(require('./data-root.cjs'),'artifacts/daily/session.json');
async function write(data){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(data,null,2));}
async function begin(){clearTimeout(timer);timer=null;enabled=true;startedAt=null;await write({status:'waiting_for_world',startedAt:null});}
async function observe(adapter,o){
 if(!enabled||startedAt||o.screens?.[0]?.name!=='world')return;
 startedAt=Date.now();await write({status:'running',startedAt,deadline:startedAt+20*60e3});
 timer=setTimeout(async()=>{enabled=false;try{await write({status:'timed_out',startedAt,endedAt:Date.now()});}finally{await adapter.page.context().close();}},20*60e3);
}
async function finish(adapter){enabled=false;clearTimeout(timer);await write({status:'completed',startedAt,endedAt:Date.now()});setTimeout(()=>adapter.page.context().close().catch(()=>{}),100);return {closing:true};}
module.exports={begin,observe,finish};
