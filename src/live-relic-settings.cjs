const fs=require('node:fs/promises');
async function read(){
 if(!process.env.HONKAI_SETTINGS_FILE)return null;
 try{return JSON.parse(await fs.readFile(process.env.HONKAI_SETTINGS_FILE,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function apply(c,s,screen){
 if(['details','team','battle','result'].includes(screen))c.settingsLocked=true;
 if(c.settingsLocked||!['world','guide','guide_index'].includes(screen)||!s)return false;
 if(!/^[\u4e00-\u9fff]{1,16}之径$/.test(s.dungeon)||!Number.isInteger(s.runs)||s.runs<0||s.runs>60)return false;
 if(c.dungeon===s.dungeon&&(c.challengeLimit||0)===s.runs)return false;
 c.history.push({type:'settings_changed',from:c.dungeon,to:s.dungeon,runs:s.runs});
 c.dungeon=s.dungeon;c.challengeLimit=s.runs||undefined;
 for(const key of ['dungeonSearch','stopThreshold','batch','pending','stability','detailProof','error','recoveryAfter'])delete c[key];
 c.retryCounts={};c.recoveryAttempts=0;c.status='running';
 return true;
}
module.exports={read,apply};
