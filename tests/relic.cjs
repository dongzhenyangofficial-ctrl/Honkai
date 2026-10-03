const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {tick,planBatch,newContext,recognize}=require('../src/relic-workflow.cjs');
const clone=x=>JSON.parse(JSON.stringify(x));
let scenarios=0;
function frame(labels=[],auto='unknown',screen){
 return {epoch:'test',id:'test:1',observedAt:Date.now(),screenshot:'fixture.png',size:{width:1440,height:709},screens:screen?[{name:screen}]:[],targets:labels.map(label=>({label,x:label.includes('/300')?1213:150,y:label.includes('/300')?43:15})),relicVision:{speed:'on',auto,autoTarget:{x:1248,y:31}}};
}
function details(n,count){return frame(['魔占之径·侵蚀隧洞','挑战',n+'/300+','挑战次数'+count,'×'+count*40]);}
async function scenario(frames,patch={}){
 scenarios++;
 let c={...newContext('test'),...patch},i=0;const actions=[];
 // Support selection is covered separately in relic-support.cjs.
 const storage={load:async()=>({...clone(c),support:{phase:'done'}}),save:async x=>{c=clone(x);}};
 const io={observe:async()=>frames[i++],handle:async(a,x)=>{actions.push(x);}};
 for(let j=0;j<frames.length;j++)await tick({epoch:'test'},io,storage);
 return {c,actions};
}
(async()=>{
 for(let n=0;n<=600;n++){let rest=n,spent=0;while(planBatch(rest)){const v=planBatch(rest)*40;rest-=v;spent+=v;}assert.equal(spent,Math.floor(n/40)*40);assert.ok(rest<40);}
 const off=frame(['1/12'],'off'),on=frame(['1/12'],'on'),team=frame(['队伍','开始挑战']);
 let r=await scenario([off,off,on,on]);assert.equal(r.actions.length,1);assert.equal(r.c.status,'auto_ready');
 r=await scenario([on,on]);assert.equal(r.actions.length,0);assert.equal(r.c.status,'auto_ready');
 r=await scenario([on,on,off,on,on,off,on,on]);assert.equal(r.actions.length,2);assert.equal(r.c.status,'auto_ready');
 assert.equal(recognize(frame(['247/300|+'])).stamina,247);
 const misplaced=frame(['247/300+']);misplaced.targets[0].y=400;assert.equal(recognize(misplaced).stamina,null);
 misplaced.targets[0].y=43;misplaced.targets[0].x=200;assert.equal(recognize(misplaced).stamina,null);
 r=await scenario([frame(['角色列表','支援角色','离队']),team,details(247,6),team,on,on]);
 assert.deepEqual(r.actions.slice(0,4).map(a=>a.key||a.label),['Escape','Escape','挑战','开始挑战']);
 assert.equal(r.c.status,'auto_ready');assert.equal(r.c.consumed,null);
 r=await scenario([frame(['1/12']),frame(['1/12'])]);assert.equal(r.actions.length,0);
 r=await scenario([details(280,6),team,off,on,on,details(280,6),team,off,on,on]);
 assert.deepEqual(r.actions.map(a=>a.label||a.requireAutoOff),['挑战','开始挑战',true,'挑战','开始挑战',true]);
 assert.equal(r.c.stamina,280);assert.equal(r.c.consumed,null);assert.deepEqual(r.c.completedBattles,[]);
 r=await scenario([details(260,1),details(260,6),team,on,on]);assert.equal(r.actions[0].action,'drag');assert.equal(r.c.batch,6);
 r=await scenario([details(20,1)]);assert.equal(r.c.status,'completed');assert.equal(r.actions.length,0);
 r=await scenario([details(40,6),details(40,1),team,on,on]);assert.equal(r.c.batch,1);
 r=await scenario([team,details(280,6),team,team]);assert.equal(r.actions[0].key,'Escape');assert.equal(r.actions.filter(a=>a.label==='开始挑战').length,1);
 r=await scenario([frame([], 'unknown','world'),frame(['星际和平指南','每日实训']),frame(['星际和平指南','生存索引','侵蚀隧洞']),frame(['星际和平指南','生存索引','魔占之径','进入'])]);assert.equal(r.actions[0].key,'F4');assert.equal(r.actions[2].label,'侵蚀隧洞');
 r=await scenario([off,frame(['战斗暂停','继续战斗'])],{status:'paused'});assert.equal(r.actions.length,0);
 r=await scenario([frame(['战斗暂停','继续战斗']),frame(['战斗暂停','继续战斗']),on,on]);assert.equal(r.actions.length,1);
 r=await scenario([on,on],{stamina:0,status:'completed'});assert.equal(r.c.status,'auto_ready'); // Historical completion cannot defeat a current battle.
 r=await scenario([team,team],{pending:{action:'开始挑战',screen:'team',at:Date.now()},detailProof:{epoch:'test',at:Date.now()}});assert.equal(r.actions.length,0); // Crash recovery must not repeat an uncertain start.
 r=await scenario([details(248,1)],{pending:{action:'drag',screen:'details',at:Date.now()-10000,expected:6}});assert.equal(r.actions.length,1);assert.equal(r.actions[0].action,'drag');
 r=await scenario([off,on,on],{pending:{action:'enable_auto',screen:'battle',at:Date.now()-10000}});assert.equal(r.actions.length,1);assert.equal(r.c.status,'auto_ready');
 r=await scenario([frame(['魔占之径·侵蚀隧洞','挑战','挑战次数1','×40'])],{stamina:280});assert.equal(r.c.status,'waiting_for_evidence');assert.equal(r.actions.length,0);assert.equal(r.c.currentStamina,null);assert.equal(r.c.stamina,280);
 const dir=path.resolve(__dirname,'../artifacts/relic');let replays=0;
 const expected={'1790491446651':'guide','1790491463754':'guide_index','1790491699135':'details','1790491708636':'team','1790491761296':'battle','1790491810818':'refill','1790494174226':'guide'};
 for(const [name,screen]of Object.entries(expected)){const file=path.join(dir,name+'.json');if(fs.existsSync(file)){assert.equal(recognize(JSON.parse(fs.readFileSync(file))).screen,screen);replays++;}}
 assert.equal(recognize(frame(['星际和平指南','得战斗胜利1次'])).screen,'guide');
 console.log(JSON.stringify({passed:true,staminaBudgets:601,scenarioGroups:scenarios,replayedObservations:replays}));
})().catch(e=>{console.error(e);process.exitCode=1;});
