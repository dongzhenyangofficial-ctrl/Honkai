const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {write}=require('../src/atomic-json.cjs');
(async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'honkai-atomic-json-')),file=path.join(directory,'timing.json');
  try{
    await write(file,{status:'old'});
    let attempts=0,waits=0;
    const busy={...fs,rename:async(from,to)=>{
      attempts++;
      if(attempts<4){assert.equal(JSON.parse(await fs.readFile(to)).status,'old');throw Object.assign(Error('sharing violation'),{code:'EPERM'});}
      return fs.rename(from,to);
    }};
    await write(file,{status:'new'},{io:busy,wait:async()=>{waits++;}});
    assert.equal(attempts,4);assert.equal(waits,3);assert.deepEqual(JSON.parse(await fs.readFile(file)),{status:'new'});
    attempts=0;
    await assert.rejects(write(file,{status:'lost'},{io:{...fs,rename:async()=>{attempts++;throw Object.assign(Error('denied'),{code:'EACCES'});}},wait:async()=>{}}),/denied/);
    assert.equal(attempts,8);assert.equal(JSON.parse(await fs.readFile(file)).status,'new');
    const names=[];
    await Promise.all([1,2].map(n=>write(file,{n},{io:{...fs,writeFile:async(p,s)=>{names.push(p);return fs.writeFile(p,s);}}})));
    assert.equal(new Set(names).size,2);assert.deepEqual(await fs.readdir(directory),['timing.json']);
    console.log('PASS atomic JSON: transient sharing violation retries, bounded persistent failure, intact destination and unique temporary files');
  }finally{await fs.rm(directory,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
