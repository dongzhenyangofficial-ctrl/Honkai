const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {parse,create}=require('../app/catalog-update.cjs');
(async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'honkai-catalog-'));
 try{
  const row=(name,a,b)=>`<tr><th>${name}</th><td></td><td></td><td></td><td><a title="${a}"></a><a title="${a}"></a><a title="${b}"></a></td></tr>`;
  const html=row('测试之径','套装甲','套装乙')+row('新增之径','套装丙','套装丁');
  assert.equal(parse(html).dungeons.length,2);assert.throws(()=>parse('<html>blocked</html>'));
  const file=path.join(dir,'catalog.json'),stateFile=path.join(dir,'state.json');
  await fs.writeFile(file,JSON.stringify({schemaVersion:1,dungeons:[{name:'测试之径',relicSets:['旧甲','旧乙'],enabled:false},{name:'保留之径',relicSets:['甲','乙'],enabled:true}]}));
  let calls=0,fail=false,date=new Date('2026-10-02T02:00:00Z');
  const check=create({file,defaults:file,stateFile,now:()=>date,fetcher:async()=>{calls++;if(fail)throw Error('offline');return {ok:true,text:async()=>html};}});
  await Promise.all([check(),check()]);assert.equal(calls,1);
  let data=JSON.parse(await fs.readFile(file));assert.equal(data.dungeons.length,3);assert.equal(data.dungeons[0].enabled,false);assert.equal(data.dungeons[0].relicSets[0],'套装甲');
  await check();assert.equal(calls,1);fail=true;date=new Date('2026-10-03T02:00:00Z');
  assert.equal((await check()).error,'offline');await check();assert.equal(calls,2);assert.deepEqual(JSON.parse(await fs.readFile(file)),data);
  date=new Date('2026-10-03T03:01:00Z');await check();assert.equal(calls,3);
  console.log('PASS catalog update: parse, merge, disabled/custom preservation, once daily, concurrency, offline retention and retry');
 }finally{await fs.rm(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
