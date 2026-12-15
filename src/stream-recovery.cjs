// A screenshot-bearing recovery decision may refresh a damaged stream once.
// This is a page reconnect, not a browser/account replacement or task restart.
function eligible(o,c,now=Date.now()) {
  if(o.simulation!==false||o.viewportStable===false||!o.screenshot||!o.videoMetrics?.available||!o.videoMetrics.streams?.length)return false;
  if((c.streamReconnects||0)>=1||!Number.isFinite(c.unknownSince)||now-c.unknownSince<30000)return false;
  if(['开始挑战','request_sms','submit_code'].includes(c.pending?.action))return false;
  if(o.targets.some(t=>t.source==='dom'||t.source==='login_dom'))return false;
  return require('./relic-workflow.cjs').recognize(o).screen==='unknown';
}
async function reconnect(adapter,input,observe) {
  await require('./runner-lifecycle.cjs').allowed();
  const old=adapter.latest;
  if(!old||old.id!==input.observationId)throw Error('STALE_OBSERVATION');
  if((adapter.streamReconnects||0)>=1)throw Error('STREAM_RECONNECT_LIMIT');
  const fresh=await observe(adapter,{fresh:true});
  const context={unknownSince:input.unknownSince,streamReconnects:adapter.streamReconnects};
  if(fresh.epoch!==old.epoch||JSON.stringify(fresh.size)!==JSON.stringify(old.size)||!eligible(fresh,context))throw Error('ACTION_PRECONDITION_CHANGED');
  const url=new URL(adapter.page.url());
  if(url.origin!=='https://sr.mihoyo.com'||!url.pathname.startsWith('/cloud'))throw Error('STREAM_TARGET_MISMATCH');
  await require('./runner-lifecycle.cjs').allowed();
  require('./daily-clock.cjs').check(adapter);
  if(input.deadline&&Date.now()>=input.deadline)throw Error('TOTAL_RUN_TIMEOUT');
  adapter.streamReconnects=(adapter.streamReconnects||0)+1;
  delete adapter.nextTaskObservation;adapter.latest=null;
  await adapter.page.reload({waitUntil:'domcontentloaded',timeout:60000});
  return {reloaded:true,verified:false};
}
module.exports={eligible,reconnect};
