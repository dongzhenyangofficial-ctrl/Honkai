const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
(async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'honkai-relic-state-'));
  process.env.RELIC_STATE_DIR=dir;
  const {initialize,tick}=require('../src/relic-workflow.cjs');
  const first=await initialize({epoch:'test'});
  const o={epoch:'test',id:'1',observedAt:Date.now(),screenshot:'fixture',size:{width:1440,height:709},targets:[{label:'1/12',x:155,y:16}],screens:[],relicVision:{speed:'on',auto:'on'}};
  const io={observe:async()=>o,handle:async()=>{throw Error('NO_ACTION_EXPECTED');}};
  await tick({epoch:'test'},io);await tick({epoch:'test'},io);
  delete require.cache[require.resolve('../src/relic-workflow.cjs')];
  const fresh=require('../src/relic-workflow.cjs');
  const resumed=await fresh.initialize({epoch:'test'},{resume:true});assert.equal(resumed.runId,first.runId);assert.equal(resumed.autoConfirmed,false);
  const second=await fresh.initialize({epoch:'test'});assert.notEqual(second.runId,first.runId);
  const archive=JSON.parse(await fs.readFile(path.join(dir,'runs',first.runId,'context.json')));assert.equal(archive.runId,first.runId);
  assert.deepEqual(archive.completedBattles,[]);assert.equal(archive.consumed,null);
  console.log('PASS: on-disk resume after module reload; separate new run; retained archive; no invented settlement');
})().catch(e=>{console.error(e);process.exitCode=1;});
