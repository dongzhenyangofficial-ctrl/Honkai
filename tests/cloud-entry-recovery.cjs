'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {classify}=require('../src/screen.cjs');
const {Workflow,newContext,reconcile,enabledActions}=require('../src/workflow.cjs');
const {Simulator}=require('../src/simulator.cjs');

const size={width:1266,height:626};
// Actual seq 167 OCR split the final word across two lines; no video remained.
const codecLabels=['提示','加载失败，开拓者可以尝试开启兼容模式后重新启','动游戏','立即切换'];
const disconnectLabels=['连接中断','因您长时间未操作游戏，已中断连接','错误码：-1022','退出游戏'];
const items=labels=>labels.map((text,index)=>({text,confidence:1,box:[[583,230+index*25],[683,230+index*25],[683,250+index*25],[583,250+index*25]]}));
const classifyOverlay=(labels,dom={})=>classify({dom:{overlay:true,enter:true,player:false,...dom},items:items(labels),size});

test('recognized cloud failures beat an overlay with or without an active player',()=>{
  for(const player of [false,true]){
    assert.equal(classifyOverlay(codecLabels,{player}).screens[0].name,'compatibility_error');
    assert.equal(classifyOverlay(disconnectLabels,{player}).screens[0].name,'disconnected');
  }
  for(const labels of [['提示'],['加载失败','立即切换'],['兼容模式','立即切换'],['连接中断'],['退出游戏']]){
    assert.equal(classifyOverlay(labels).screens[0].name,'loading');
  }
});

test('explicit queue evidence still wins and an unknown overlay still blocks the homepage',()=>{
  for(const labels of [[],codecLabels,disconnectLabels]){
    assert.equal(classifyOverlay(labels,{queue:true}).screens[0].name,'queue');
  }
  assert.equal(classifyOverlay(['提示']).screens[0].name,'loading');
});

async function pendingEntryFailure(failure,{repeat=false,returnScreen='authenticated'}={}){
  let injected=false;
  const observed=[],prepared=[];
  const adapter=new Simulator({delay:0,observationHook:(observation,sim)=>{
    if(!injected&&sim.applied.at(-1)==='enter_cloud'){
      injected=true;sim.screen=failure;sim.pendingTransition=null;
    }
    if(['compatibility_error','disconnected'].includes(sim.screen)){
      Object.assign(observation,classifyOverlay(sim.screen==='compatibility_error'?codecLabels:disconnectLabels));
      observation.signature=sim.screen;
    }
  }});
  const execute=adapter.execute.bind(adapter);
  adapter.execute=async command=>{
    const result=await execute(command);
    if(command.action==='switch_compatibility'||command.action==='exit_disconnected'){
      adapter.schedule(repeat?failure:returnScreen,0);
    }
    return result;
  };
  const context=newContext();
  const result=await new Workflow({adapter,context,config:{pollMs:1000,maxAgentCalls:0},
    save:async state=>{if(state.pending)prepared.push(state.pending.action);},
    event:async event=>{if(event.type==='observed')observed.push(event.screen);}}).run();
  return {result,adapter,observed,prepared};
}

test('pending enter_cloud fails explicitly, switches compatibility once and reaches the world without an agent',async()=>{
  for(const returnScreen of ['authenticated','title']){
    const {result,adapter,observed,prepared}=await pendingEntryFailure('compatibility_error',{returnScreen});
    assert.equal(result.status,'completed',result.error);
    assert.deepEqual(adapter.applied,returnScreen==='authenticated'
      ?['enter_cloud','switch_compatibility','enter_cloud','enter_world']
      :['enter_cloud','switch_compatibility','enter_world']);
    assert.equal(result.compatibilitySwitches,1);assert.equal(result.agentCalls,0);
    assert.ok(prepared.includes('enter_cloud'));
    assert.equal(observed.filter(screen=>screen==='compatibility_error').length,1);
    const failed=result.recent.find(entry=>entry.type==='transition_failed');
    assert.equal(failed.action,'enter_cloud');assert.equal(failed.screen,'compatibility_error');
    assert.equal(failed.reason,'recognized_cloud_failure');assert.ok(failed.observationId);
    assert.equal(result.pending,null);assert.equal(adapter.starts,0);
  }
});

test('pending enter_cloud with a disconnected overlay permits one exit and re-enters the existing account',async()=>{
  const {result,adapter}=await pendingEntryFailure('disconnected');
  assert.equal(result.status,'completed',result.error);
  assert.deepEqual(adapter.applied,['enter_cloud','exit_disconnected','enter_cloud','enter_world']);
  assert.equal(result.reconnects,1);assert.equal(result.agentCalls,0);assert.equal(adapter.starts,0);
  assert.ok(result.recent.some(entry=>entry.type==='transition_failed'&&entry.action==='enter_cloud'&&entry.screen==='disconnected'));
});

test('repeated recognized recovery failures retain the once-only limits',async()=>{
  for(const [failure,action,counter] of [['compatibility_error','switch_compatibility','compatibilitySwitches'],['disconnected','exit_disconnected','reconnects']]){
    const {result,adapter}=await pendingEntryFailure(failure,{repeat:true});
    assert.equal(result.status,'blocked');assert.equal(adapter.applied.filter(value=>value===action).length,1);
    assert.equal(result[counter],1);assert.equal(result.agentCalls,0);assert.equal(result.pending,null);
    assert.ok(result.recent.some(entry=>entry.type==='transition_failed'&&entry.action===action));
    assert.equal(adapter.starts,0);
  }
});

test('unknown overlays preserve pending entry and wait for the ordinary transition',async()=>{
  const adapter=new Simulator({delay:2,observationHook:(observation,sim)=>{
    if(sim.screen==='loading')Object.assign(observation,classifyOverlay(['提示']));
  }});
  const saved=[];
  const result=await new Workflow({adapter,context:newContext(),save:async state=>saved.push(state),config:{pollMs:1000,maxAgentCalls:0}}).run();
  assert.equal(result.status,'completed',result.error);
  assert.deepEqual(adapter.applied,['enter_cloud','enter_world']);
  assert.ok(saved.some(state=>state.pending?.action==='enter_cloud'&&state.recent.some(entry=>entry.type==='issued')));
  assert.equal(saved.some(state=>state.recent.some(entry=>entry.type==='transition_failed')),false);
  assert.equal(result.agentCalls,0);
});

test('recognized cloud failures clear only cloud transition pending actions',()=>{
  for(const action of ['enter_cloud','accept_agreement','enter_world','dismiss_notice','switch_compatibility','exit_disconnected']){
    const context=newContext();context.pending={action,id:'pending-'+action,preparedAt:0};
    reconcile(context,{id:'observation-1'},'compatibility_error',false);
    assert.equal(context.pending,null);assert.equal(context.recent.at(-1).type,'transition_failed');
    assert.deepEqual(enabledActions(context,{targets:[{label:'立即切换'}]},'compatibility_error'),['switch_compatibility']);
  }
  for(const action of ['request_sms','submit_code','open_login','start_battle','ack_result','inspect_stamina','return_world']){
    const context=newContext();context.pending={action,id:'pending-'+action,preparedAt:0};
    reconcile(context,{id:'observation-1'},'compatibility_error',false);
    assert.equal(context.pending.action,action);assert.equal(context.recent.length,0);
    assert.deepEqual(enabledActions(context,{targets:[{label:'立即切换'}]},'compatibility_error'),[]);
  }
});
