const fs=require('node:fs/promises');
const catalog=require('./catalog.cjs'),product=require('./product.cjs');
const source='https://wiki.biligame.com/sr/'+encodeURIComponent('侵蚀隧洞');
function parse(html){
 const dungeons=[];
 for(const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)){
  const cells=[...row[1].matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/g)].map(m=>m[1]);
  const name=cells[0]?.replace(/<[^>]*>/g,'').trim();
  if(!/^[\u4e00-\u9fff]{1,16}之径$/.test(name||''))continue;
  const relicSets=[...new Set([...String(cells[4]).matchAll(/<a\b[^>]*title="([^"<>]+)"/g)].map(m=>m[1]))];
  if(relicSets.length!==2)throw Error('副本奖励格式发生变化：'+name);
  dungeons.push({name,relicSets,enabled:true});
 }
 return catalog.validate({schemaVersion:1,dungeons});
}
function create({file,defaults,stateFile,fetcher=fetch,now=()=>new Date()}){
 let active;
 async function check(){
  const date=now(),day=product.day(date),state=await product.read(stateFile,{});
  if(state.checkedDay===day||state.retryAt>date.getTime())return state;
  try{
   const old=await catalog.load(file,defaults);
   const response=await fetcher(source,{signal:AbortSignal.timeout(20000)});
   if(!response.ok)throw Error('HTTP '+response.status);
   const incoming=parse(await response.text());
   if(incoming.dungeons.length<Math.min(10,old.dungeons.length))throw Error('副本列表不完整');
   const byName=new Map(incoming.dungeons.map(d=>[d.name,d]));
   const dungeons=old.dungeons.map(d=>byName.has(d.name)?{...byName.get(d.name),enabled:d.enabled}:d);
   for(const d of incoming.dungeons)if(!old.dungeons.some(x=>x.name===d.name))dungeons.push(d);
   const changed=JSON.stringify(dungeons)!==JSON.stringify(old.dungeons);
   if(changed){const {file:ignored,...value}=old;await fs.copyFile(file,file+'.bak');await product.write(file,catalog.validate({...value,updatedAt:day,sources:[...new Set([...(value.sources||[]),source])],dungeons}));}
   const result={checkedDay:day,checkedAt:date.toISOString(),changed,count:dungeons.length};await product.write(stateFile,result);return result;
  }catch(e){const result={...state,error:e.message,retryAt:date.getTime()+3600000};await product.write(stateFile,result);return result;}
 }
 return ()=>active||(active=check().finally(()=>{active=null;}));
}
module.exports={parse,create,source};
