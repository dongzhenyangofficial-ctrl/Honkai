const assert=require('node:assert/strict');
const {tick,newContext,recognize}=require('../src/relic-workflow.cjs');
const {contracts}=require('../src/relic-recovery.cjs');
const clone=x=>JSON.parse(JSON.stringify(x));
(async()=>{
 let c=newContext('test'),screen='login',facts={},actions=[];
 const frame=()=>({epoch:'test',id:'login-test',observedAt:Date.now(),size:{width:1440,height:709},targets:[],screens:[{name:screen}],facts});
 const storage={load:async()=>clone(c),save:async x=>{c=clone(x);}};
 const io={observe:async()=>frame(),handle:async(a,cmd)=>{actions.push(cmd.loginAction);}};
 const step=()=>tick({epoch:'test'},io,storage);
 await step();assert.equal(c.inputReason,'phone_required');assert.equal(actions.length,0);
 facts={phoneAvailable:true};await step();assert.deepEqual(actions,['request_sms']);
 screen='sms_wait';await step();assert.equal(c.inputReason,'verification_code');
 await step();assert.equal(actions.length,1);
 facts.codeAvailable=true;await step();assert.equal(actions.at(-1),'submit_code');
 screen='code_rejected';facts.codeAvailable=false;await step();assert.equal(c.inputReason,'code_rejected');
 facts.codeAvailable=true;await step();assert.equal(actions.at(-1),'submit_code');
 for(const [state,action]of [['authenticated','enter_cloud'],['agreement','accept_agreement'],['title','enter_world']]){
  screen=state;await step();assert.equal(actions.at(-1),action);
 }
 screen='world';await step();assert.equal(c.phase,'world');assert.equal(c.agentCalls,0);
 const overlay={...frame(),screens:[{name:'disconnected'}],targets:['星际和平指南','生存索引','魔占之径','进入'].map((label,i)=>({label,x:i*100,y:20}))};
 const f=recognize(overlay);assert.equal(f.screen,'disconnected');assert.deepEqual(Object.keys(contracts(overlay,f,newContext('test'))),['exit_disconnected']);
 console.log('PASS relic login: input waits, SMS once, rejected code retry, shared login transitions, overlay priority');
})().catch(e=>{console.error(e);process.exitCode=1;});
