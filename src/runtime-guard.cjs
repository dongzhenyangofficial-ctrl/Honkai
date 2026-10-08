const limits={total:20*60e3,noProgress:20*60e3,queue:Infinity,loading:3*60e3,needs_input:5*60e3,waiting_for_evidence:60e3,quality:90e3,unknown:2*60e3,battle:20*60e3};
function check(c,o,screen,now=Date.now(),options={}){
 const l={...limits,...options},r=c.runtime||={startedAt:now,lastProgressAt:now,seen:[],waitKey:null,waitSince:now};
 if(screen==='queue'){r.startedAt=now;r.lastProgressAt=now;r.waitKey='queue';r.waitSince=now;return true;}
 const value=[screen,c.currentStamina??null,...o.targets.map(t=>t.label).filter(s=>/^挑战次数\d+$|^\d+\/\d+$/.test(s))].join('|');
 if(!r.seen.includes(value)&&!['unknown','loading','queue'].includes(screen)){r.seen.push(value);r.lastProgressAt=now;r.seen=r.seen.slice(-200);}
 const poor=o.quality?.usable===false;
 const wait=poor?'quality':c.status==='needs_input'?'needs_input':c.status==='waiting_for_evidence'?'waiting_for_evidence':screen;
 if(r.waitKey!==wait){r.waitKey=wait;r.waitSince=now;}
 const reason=now-r.startedAt>=l.total?'TOTAL_TIMEOUT':now-r.lastProgressAt>=l.noProgress?'NO_PROGRESS_TIMEOUT':l[wait]&&now-r.waitSince>=l[wait]?'WAIT_TIMEOUT:'+wait:null;
 if(reason){c.status='timed_out';c.error=reason;c.stoppedAt=now;c.stopEvidence=o.screenshot;return false;}
 return true;
}
function stable(c,key,now=Date.now()){
 const v=c.stability;
 if(!v||v.key!==key){c.stability={key,firstAt:now};return false;}
 return now-v.firstAt>=1000;
}
module.exports={check,stable,limits};
