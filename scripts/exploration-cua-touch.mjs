// Invoke only with the current tab's documented and permitted CDP capability.
// No connection creation, emulation changes, page injection, retries or timers.
export async function swipeTouch(cdp,{from,to,viewport,steps=6}){
  if(!cdp||typeof cdp.send!=='function')throw new Error('Documented tab CDP capability required');
  if(!Array.isArray(viewport)||viewport.length!==2||!viewport.every(v=>Number.isFinite(v)&&v>0))throw new Error('viewport required');
  for(const p of [from,to])if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||p.some((v,i)=>v<0||v>=viewport[i]))throw new Error('point outside observed viewport');
  if(!Number.isInteger(steps)||steps<1||steps>16)throw new Error('steps must be 1..16');
  if(Math.hypot(to[0]-from[0],to[1]-from[1])>400)throw new Error('swipe limited to 400 CSS pixels');
  const trace={startedAt:new Date().toISOString(),from,to,steps,calls:[],status:'running',evidenceLimit:'returned commands do not prove touch delivery or game camera movement'};
  async function send(type,p){const params={type,touchPoints:p?[{id:1,x:p[0],y:p[1],radiusX:1,radiusY:1,force:0.5}]:[]};const call={...params,startedAt:new Date().toISOString()};trace.calls.push(call);try{await cdp.send('Input.dispatchTouchEvent',params);call.returnedAt=new Date().toISOString()}catch(e){call.error=String(e);throw e}}
  let attemptedStart=false;
  try{attemptedStart=true;await send('touchStart',from);for(let i=1;i<=steps;i++)await send('touchMove',[from[0]+(to[0]-from[0])*i/steps,from[1]+(to[1]-from[1])*i/steps]);await send('touchEnd');trace.status='returned'}
  catch(e){trace.status='failed_no_retry';trace.error=String(e);if(attemptedStart){try{await send('touchCancel');trace.cleanup='cancel_returned'}catch(cleanup){trace.cleanup='cancel_failed';trace.cleanupError=String(cleanup)}}}
  trace.finishedAt=new Date().toISOString();return trace;
}
