const fs=require('node:fs/promises'),path=require('node:path');
function day(now=new Date()){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);}
function gameDay(now=new Date()){return day(new Date(+now-4*3600000));}
function resetAt(now=new Date()){return new Date(gameDay(now)+'T04:00:00+08:00').getTime()+86400000;}
function scheduledAt(s,now=new Date()){const [h,m]=s.time.split(':').map(Number);return new Date(gameDay(now)+'T04:00:00+08:00').getTime()+((h*60+m-240+1440)%1440)*60000;}
function nextAt(s,record,attempt,now=new Date()){
 if(!s.enabled)return null;
 const terminal=['completed','partial','blocked'].includes(record?.status),paused=attempt?.pausedDay===gameDay(now);
 if(terminal||paused)return scheduledAt(s,new Date(resetAt(now)));
 return Math.max(+now,scheduledAt(s,now),attempt?.day===gameDay(now)?attempt.nextAt||0:0);
}
function minutes(now=new Date()){const p=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now).split(':').map(Number);return p[0]*60+p[1];}
const defaults={schema:2,dungeon:'魔占之径',time:'09:00',enabled:false,runs:0,autoLaunch:false,rememberPhone:false,phone:''};
function settings(value){if(typeof value.enabled!=='boolean'||typeof value.autoLaunch!=='boolean'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time)||!Number.isInteger(value.runs)||value.runs<0||value.runs>60)throw Error('设置无效');const dungeon=value.dungeon??defaults.dungeon;if(!/^[\u4e00-\u9fff]{1,16}之径$/.test(dungeon))throw Error('请输入完整副本名，例如魔占之径');const rememberPhone=value.rememberPhone===true;const phone=rememberPhone?String(value.phone||'').trim():'';if(rememberPhone&&!/^1\d{10}$/.test(phone))throw Error('保存手机号前请输入正确的11位手机号码');return {...defaults,rememberPhone,phone,dungeon,time:value.time,enabled:value.enabled,runs:value.runs,autoLaunch:value.autoLaunch};}
function due(s,record,attempt,now=new Date()){
 if(!s.enabled||['completed','partial','blocked'].includes(record?.status)||attempt?.pausedDay===gameDay(now))return false;
 return +now>=scheduledAt(s,now)&&(!attempt||attempt.day!==gameDay(now)||+now>=(attempt.nextAt||0));
}
async function read(file,fallback){try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}}
async function write(file,value){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file+'.tmp',JSON.stringify(value,null,2));await fs.rename(file+'.tmp',file);}
async function cleanup(directory,now=new Date()){
 const cutoff=new Date(day(now)+'T00:00:00+08:00').getTime()-2*86400000;
 async function walk(dir){for(const e of await fs.readdir(dir,{withFileTypes:true}).catch(()=>[])){const p=path.join(dir,e.name);if(e.isSymbolicLink())continue;if(e.isDirectory())await walk(p);else if((await fs.stat(p)).mtimeMs<cutoff)await fs.unlink(p);}}
 await walk(directory);
}
module.exports={day,gameDay,resetAt,scheduledAt,nextAt,minutes,defaults,settings,due,read,write,cleanup};
