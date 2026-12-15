// Explicit opt-in: real model calls over recorded screenshots; no game input.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {CodexAgent}=require('../src/codex-agent.cjs');
const {contracts}=require('../src/relic-recovery.cjs');
const {recognize,newContext}=require('../src/relic-workflow.cjs');
(async()=>{
  const images=process.argv.slice(2);assert.equal(images.length,2,'Supply corrupt-stream PNG and ambiguous-speed battle PNG');
  const directory=path.resolve('artifacts/verification/recovery-20261010/agent-replay');
  const agent=new CodexAgent(directory,{dynamicActions:true,prompt:path.resolve('prompts/relic-recovery.md')});
  const results=[];
  for(const [i,name,expected] of [[0,'corrupt-stream','reconnect_stream'],[1,'battle-speed-unknown','enable_auto']]){
    const o=structuredClone(require('./fixtures/recovery-20261010/'+name+'.json').observation);
    o.screenshot=path.resolve(images[i]);
    const c={...newContext(o.epoch),unknownSince:Date.now()-40000};
    const f=recognize(o),allowed=contracts(o,f,c);
    const decision=await agent.decide({observation:o,context:c,recognition:f,reason:i?'SPEED_STATE_UNRECOGNIZED':'UNRECOGNIZED_SCREEN',allowedActions:Object.keys(allowed),contracts:allowed});
    results.push({name,decision,expected,executed:false});
    await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(results,null,2));
    assert.equal(decision.observationId,o.id);assert.equal(decision.action,expected);assert.ok(allowed[decision.action].expected.includes(decision.expected));
    console.log('PASS real agent screenshot replay:',name,decision.action);
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
