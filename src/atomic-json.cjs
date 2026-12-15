const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
// Windows readers/antivirus can temporarily deny replacement. Keep the old
// destination intact and retry a unique prepared file, never delete the target.
async function write(file,data,{io=fs,wait=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  await io.mkdir(path.dirname(file),{recursive:true});
  const temporary=file+'.'+process.pid+'.'+randomUUID()+'.tmp';
  try{
    await io.writeFile(temporary,JSON.stringify(data,null,2));
    for(let attempt=0;;attempt++){
      try{await io.rename(temporary,file);return;}
      catch(error){
        if(!['EPERM','EACCES','EBUSY'].includes(error.code)||attempt>=7)throw error;
        await wait(Math.min(250,25*2**attempt));
      }
    }
  }finally{await io.rm(temporary,{force:true}).catch(()=>{});}
}
module.exports={write};
