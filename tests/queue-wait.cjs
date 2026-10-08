const assert=require('node:assert/strict');
const {classify}=require('../src/screen.cjs');
const guard=require('../src/runtime-guard.cjs');
const observation=dom=>classify({dom,items:[],size:{width:1440,height:765}});
for(const dom of [{queue:true,overlay:true,enter:true},{queue:true,loading:true},{queue:true,player:true,overlay:true}]){
 assert.equal(observation(dom).screens[0].name,'queue');
}
assert.equal(observation({overlay:true,enter:true}).screens[0].name,'loading');
assert.equal(observation({loading:true}).screens[0].name,'loading');
const c={},o={targets:[],screenshot:'queue.png'};
assert.equal(guard.check(c,o,'loading',0),true);
for(let now=1000;now<=3600000;now+=1000)assert.equal(guard.check(c,o,'queue',now),true);
assert.equal(guard.check(c,o,'loading',3601000),true);
assert.equal(guard.check(c,o,'loading',3780999),true);
assert.equal(guard.check(c,o,'loading',3781000),false);
assert.equal(c.error,'WAIT_TIMEOUT:loading');
console.log('PASS queue overlay classification, one-hour queue, fresh bounded loading after queue');
