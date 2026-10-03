const fs=require('node:fs/promises'),path=require('node:path');
function validate(value){
 if(value?.schemaVersion!==1||!Array.isArray(value.dungeons)||!value.dungeons.length)throw Error('副本配置格式无效：需要 schemaVersion: 1 和 dungeons 数组');
 const names=new Set();for(const d of value.dungeons){if(!d||typeof d.name!=='string'||!/^[\u4e00-\u9fff]{1,16}之径$/.test(d.name)||names.has(d.name)||typeof d.enabled!=='boolean'||!Array.isArray(d.relicSets)||d.relicSets.length!==2||d.relicSets.some(s=>typeof s!=='string'||!s.trim()||s.length>60))throw Error('副本条目无效或重名：'+String(d?.name));names.add(d.name);}
 if(!value.dungeons.some(d=>d.enabled))throw Error('至少需要启用一个副本');return value;
}
async function load(file,defaults){
 try{await fs.access(file);}catch(e){if(e.code!=='ENOENT')throw e;await fs.mkdir(path.dirname(file),{recursive:true});await fs.copyFile(defaults,file,require('node:fs').constants.COPYFILE_EXCL).catch(e=>{if(e.code!=='EEXIST')throw e;});}
 try{return {...validate(JSON.parse((await fs.readFile(file,'utf8')).replace(/^\uFEFF/,''))),file};}catch(e){throw Error('无法加载副本配置：'+e.message);}
}
module.exports={validate,load};
