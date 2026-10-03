// Mainland server game day: 04:00 Asia/Shanghai through 03:59 the following day.
function dateKey(now=new Date()){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(+now-4*3600000));}
function shouldSkipCommission(state,date){return state.date===date&&state.commission?.status==='completed';}
module.exports={dateKey,shouldSkipCommission};
