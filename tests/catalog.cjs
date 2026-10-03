const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{load,validate}=require('../app/catalog.cjs');
(async()=>{const defaults=path.resolve('config/relic-dungeons.json'),dir=await fs.mkdtemp(path.join(os.tmpdir(),'relic-catalog-')),file=path.join(dir,'catalog.json');try{
 const expected=JSON.parse(await fs.readFile(defaults,'utf8'));const first=await load(file,defaults);assert.deepEqual(first.dungeons,expected.dungeons);assert(first.dungeons.some(d=>d.name==='雳涌之径'));
 const edited=structuredClone(first);edited.dungeons[0].enabled=false;await fs.writeFile(file,'\uFEFF'+JSON.stringify(edited));assert.equal((await load(file,defaults)).dungeons[0].enabled,false);
 assert.throws(()=>validate({...edited,dungeons:[edited.dungeons[1],edited.dungeons[1]]}));assert.throws(()=>validate({...edited,schemaVersion:2}));
 await fs.writeFile(file,'broken');await assert.rejects(()=>load(file,defaults),/无法加载副本配置/);assert.equal(await fs.readFile(file,'utf8'),'broken');
 console.log('PASS catalog: all configured entries, first-run copy, reload edited config, preserve overrides, BOM, duplicates and invalid JSON');
 }finally{await fs.unlink(file);await fs.rmdir(dir);}})().catch(e=>{console.error(e);process.exitCode=1;});
