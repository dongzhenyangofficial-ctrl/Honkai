const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
function eligible(input,o,now=Date.now()){
 const navigation=input.action==='key'&&input.key==='Escape'||input.action==='click'&&(
  ['委托','进入','侵蚀隧洞','生存索引'].includes(input.label)||
  input.intent==='support_open'&&input.label==='支援'||
  input.intent==='support_step'&&(input.label==='支援角色'||/^zzz(?:$|[（(\s])/i.test(input.label||''))||
  input.intent==='open_survival'&&input.requiredLabels?.includes('星际和平指南'));
 return navigation&&!input.rewardDismiss&&!input.activityGift&&!input.requireAutoOn&&!input.requireAutoOff&&!input.requireSpeedOff&&
  o.quality?.usable!==false&&o.viewportStable!==false&&o.capturedAt>0&&now-o.capturedAt<15000&&now-o.observedAt<1500&&
  input.requiredLabels?.length>0&&input.requiredLabels.every(label=>o.targets.some(t=>t.label===label&&t.source==='ocr'));
}
async function unchanged(adapter,input,o){
 if(!eligible(input,o)||!adapter.relicVisionWorker)return false;
 const file=path.join(adapter.directory,randomUUID()+'.navigation.png');
 try{
  const blocked=await adapter.page.locator('.van-overlay,iframe').filter({visible:true}).count();
  if(blocked)return false;
  await require('./capture.cjs').capture(adapter.page,file,adapter.ocr,{size:o.size});
  const labels=[...input.requiredLabels,input.rowLabel,input.label].filter(Boolean);
  const points=labels.map(label=>o.targets.find(t=>t.label===label));
  if(!input.label&&Number.isFinite(input.x)&&Number.isFinite(input.y))points.push({x:input.x,y:input.y});
  if(points.some(t=>!t||!Number.isFinite(t.x)||!Number.isFinite(t.y)))return false;
  const result=await adapter.relicVisionWorker.read(file,{compare:o.screenshot,points:points.map(t=>({x:t.x,y:t.y}))});
  return result?.unchanged===true;
 }catch{return false;}finally{await fs.rm(file,{force:true}).catch(()=>{});}
}
module.exports={eligible,unchanged};
