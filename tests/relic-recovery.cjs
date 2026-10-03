const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {OcrClient}=require('../src/ocr-client.cjs');
const {tick,newContext,recognize}=require('../src/relic-workflow.cjs');
const {CodexAgent}=require('../src/codex-agent.cjs');
const dir=path.resolve('artifacts/relic-recovery-tests');
const sources=[['category-hidden','C:/Users/admin/AppData/Local/Temp/codex-clipboard-03377a23-faaa-4888-adef-022f7e6b54e2.png'],['category-visible','C:/Users/admin/AppData/Local/Temp/codex-clipboard-afffbfa8-8209-40e9-92b2-390c9ee35a73.png']];
const clone=x=>JSON.parse(JSON.stringify(x));
async function fixture(name,source){
 const file=path.join(dir,name+'.json');try{return JSON.parse(await fs.readFile(file));}catch{}
 const screenshot=path.join(dir,name+'.png');await fs.copyFile(source,screenshot);
 const {promisify}=require('node:util'),{execFile}=require('node:child_process');
 const result=await promisify(execFile)('python',['-c','from PIL import Image; import json,sys; print(json.dumps(Image.open(sys.argv[1]).size))',screenshot],{windowsHide:true});
 const [width,height]=JSON.parse(result.stdout),ocr=new OcrClient();let items;
 try{items=await ocr.read(screenshot);}finally{ocr.close();}
 const o={epoch:'test',id:name,observedAt:Date.now(),size:{width,height},screenshot,simulation:true,screens:[],targets:items.filter(i=>i.confidence>=.7).map(i=>({label:i.text.replace(/\s/g,''),x:i.box.reduce((s,p)=>s+p[0],0)/4,y:i.box.reduce((s,p)=>s+p[1],0)/4,source:'ocr'}))};
 await fs.writeFile(file,JSON.stringify(o,null,2));return o;
}
function screen(labels,auto){return {epoch:'test',id:'simulated',simulation:true,observedAt:Date.now(),size:{width:1440,height:709},screenshot:null,screens:[],targets:labels.map(label=>({label,x:label.includes('/300')?1213:155,y:label.includes('/300')?43:16})),relicVision:{speed:'on',auto,autoTarget:{x:1248,y:31}}};}
async function run(initial,omit,agent){
 let c=newContext('test'),index=0;const actions=[];
 if(omit)c.disabledRules=['enter_dungeon'];
 const frames=[initial,screen(['魔占之径·侵蚀隧洞','40/300+','挑战次数1','×40','挑战']),screen(['队伍','开始挑战']),screen(['1/2'],'off'),screen(['1/2'],'on')];
 const io={agent,observe:async()=>clone(frames[index]),handle:async(a,command)=>{actions.push(command.rowLabel?'enter_dungeon':command.requireAutoOff?'enable_auto':command.label);index=Math.min(index+1,4);}};
 const storage={load:async()=>({...clone(c),support:{phase:'done'}}),save:async x=>{c=clone(x);}};
 for(let n=0;n<10&&c.status!=='auto_ready';n++)await tick({epoch:'test'},io,storage);
 assert.equal(c.status,'auto_ready',JSON.stringify(c));assert.equal(c.consumed,null);assert.deepEqual(c.completedBattles,[]);
 return {actions,agentCalls:c.agentCalls,status:c.status,history:c.history};
}
(async()=>{
 await fs.mkdir(dir,{recursive:true});const report=[];
 for(const [name,source]of sources){
  const o=await fixture(name,source);assert.equal(recognize(o).screen,'guide_index');
  if(name==='category-hidden')assert.ok(!o.targets.some(t=>t.label==='侵蚀隧洞'));
  const baseline=await run(o,false);assert.equal(baseline.agentCalls,0);
  const agent=process.argv.includes('--real')?new CodexAgent(path.join(dir,name+'-agent'),{prompt:path.resolve('prompts/relic-recovery.md'),dynamicActions:true}):{decide:async r=>({action:'enter_dungeon',observationId:r.observation.id,expected:'details',reason:'Named dungeon row is visible; ignore left pane scroll.'})};
  const recovery=await run(o,true,agent);assert.equal(recovery.agentCalls,1);assert.deepEqual(recovery.actions,baseline.actions);
  report.push({name,passed:true,baseline,recovery});console.log('PASS:',name,'realAgent='+process.argv.includes('--real'));
 }
 await fs.writeFile(path.join(dir,process.argv.includes('--real')?'real-report.json':'report.json'),JSON.stringify(report,null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
