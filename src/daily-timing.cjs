const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
async function read(file){try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function write(file,data){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file+'.tmp',JSON.stringify(data,null,2));await fs.rename(file+'.tmp',file);}
const elapsed=(from,to)=>Math.max(0,to-from);
function close(a,status,at){for(const s of a.stages)if(s.endedAt==null)s.endedAt=at;a.endedAt=at;a.updatedAt=at;a.status=status;}
async function begin(file,day,source,now=Date.now()){
 const data=await read(file)||{day,attempts:[]};
 for(const a of data.attempts)if(a.endedAt==null){close(a,'interrupted',a.updatedAt);a.incomplete=true;}
 const previous=data.attempts.at(-1);
 const a={id:randomUUID(),source,startedAt:now,updatedAt:now,status:'running',stages:[{name:'login',startedAt:now}],waitBeforeUnknown:previous?.status==='interrupted',waitBeforeMs:previous&&['failed','timed_out','stopped'].includes(previous.status)?elapsed(previous.endedAt,now):0};
 data.attempts.push(a);await write(file,data);return a.id;
}
async function update(file,id,change,now=Date.now()){
 const data=await read(file),a=data?.attempts.find(a=>a.id===id);if(!a||a.endedAt!=null)return;
 a.updatedAt=now;change(a,now);await write(file,data);
}
const touch=(file,id,now)=>update(file,id,()=>{},now);
const stage=(file,id,name,now)=>update(file,id,(a,at)=>{if(a.stages.at(-1)?.name===name)return;for(const s of a.stages)if(s.endedAt==null)s.endedAt=at;a.stages.push({name,startedAt:at});},now);
const finish=(file,id,status,now)=>update(file,id,(a,at)=>close(a,status,at),now);
function summary(data,{activeId,now=Date.now(),waiting=false}={}){
 if(!data?.attempts.length)return null;
 const attempts=data.attempts.map(a=>{const live=a.id===activeId&&a.endedAt==null,end=a.endedAt??(live?now:a.updatedAt),stages={};for(const s of a.stages)stages[s.name]=(stages[s.name]||0)+elapsed(s.startedAt,s.endedAt??end);return {...a,status:a.endedAt==null&&!live?'interrupted':a.status,incomplete:!!a.incomplete||a.endedAt==null&&!live,durationMs:elapsed(a.startedAt,end),stages};});
 const last=attempts.at(-1),stages={};for(const a of attempts)for(const [name,ms] of Object.entries(a.stages))stages[name]=(stages[name]||0)+ms;
 return {last,count:attempts.length,totalMs:attempts.reduce((n,a)=>n+a.durationMs,0),stages,incomplete:attempts.some(a=>a.incomplete),waitIncomplete:attempts.some(a=>a.waitBeforeUnknown)||last.incomplete,waitMs:attempts.reduce((n,a)=>n+a.waitBeforeMs,0)+(waiting&&last.endedAt!=null&&['failed','timed_out','stopped'].includes(last.status)?elapsed(last.endedAt,now):0)};
}
module.exports={read,begin,touch,stage,finish,summary};
