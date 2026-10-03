const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const stamps=new Map();
module.exports=function reload(){
 if(process.env.HONKAI_DEV!=='1')return;
 const changed=[],next=new Map();
 for(const file of Object.keys(require.cache)){
  if(path.dirname(file)!==__dirname||file===__filename)continue;
  const text=fs.readFileSync(file,'utf8');
  if(stamps.has(file)&&stamps.get(file)!==text){new vm.Script(require('node:module').wrap(text),{filename:file});changed.push(file);}
  next.set(file,text);
 }
 const invalid=new Set(changed);let added=true;
 while(added){added=false;for(const [file,mod]of Object.entries(require.cache))if(path.dirname(file)===__dirname&&!invalid.has(file)&&mod.children.some(c=>invalid.has(c.id))){invalid.add(file);added=true;}}
 for(const file of invalid)delete require.cache[file];
 for(const [file,text]of next)stamps.set(file,text);
};
