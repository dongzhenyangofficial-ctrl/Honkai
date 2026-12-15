const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../app/ui/renderer.js'),'utf8');
const describe=vm.runInNewContext('('+source.split('\n').find(line=>line.startsWith('function describe('))+')');
for(const [auto,label]of [['on','已开启'],['off','已关闭'],['unknown','状态未知'],[true,'已开启'],[false,'状态未知'],[undefined,'状态未知']]){
 const text=describe(JSON.stringify({task:'relic',phase:'battle',auto}));assert.ok(text.includes('自动战斗'+label),text);
}
assert.ok(!describe(JSON.stringify({task:'relic',phase:'loading',auto:'on'})).includes('自动战斗'));
console.log('PASS automatic battle log UI: on/off/unknown and historical booleans');
