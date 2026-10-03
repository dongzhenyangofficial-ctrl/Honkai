async function run(adapter,mode='inspect'){
 const f=adapter.loginFrame();if(!f)return {login:false};
 const snapshot=()=>f.evaluate(()=>{const input=document.querySelector('input[placeholder="手机号"]'),button=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='获取验证码');return {phoneLength:input?.value.length,phoneValid:input?.checkValidity(),checked:document.querySelector('input[type="checkbox"]')?.checked,sendEnabled:button?!button.disabled:null,events:window.__loginAuditEvents||[],text:document.body.innerText.replace(/\d{6,}/g,'[redacted]')};});
 if(mode==='monitor_manual'){
  if(adapter.auditManualStop)adapter.auditManualStop();adapter.auditManualEvents=[];
  const listener=async r=>{if(!r.url().includes('createLoginCaptcha'))return;try{const j=await r.json();const event={at:new Date().toISOString(),status:r.status(),retcode:j.retcode,message:String(j.message||'').replace(/\d{6,}/g,'[redacted]')};adapter.auditManualEvents.push(event);const fs=require('node:fs/promises'),path=require('node:path');await fs.writeFile(path.join(adapter.directory,'manual-login-audit.json'),JSON.stringify(adapter.auditManualEvents,null,2));}catch{}};
  adapter.page.on('response',listener);adapter.auditManualStop=()=>adapter.page.off('response',listener);const timer=setTimeout(adapter.auditManualStop,300000);timer.unref();return {monitoring:true,expiresInSeconds:300};
 }
 if(mode==='inspect')return snapshot();
 if(mode==='prepare'){
  await f.evaluate(()=>{window.__loginAuditEvents=[];if(window.__loginAuditHook)return;window.__loginAuditHook=true;for(const type of ['focus','blur','keydown','beforeinput','input','change','click'])document.addEventListener(type,e=>{if(e.target.matches('input[placeholder="手机号"],input[type="checkbox"],button,button span'))window.__loginAuditEvents.push({type,trusted:e.isTrusted,length:e.target.value?.length,at:Date.now()});},true);});
  const phone=await f.getByPlaceholder('手机号',{exact:true}).inputValue();if(!/^1\d{10}$/.test(phone))throw Error('AUDIT_REQUIRES_EXISTING_PHONE');
  const before=await snapshot();await f.getByPlaceholder('手机号',{exact:true}).fill('');await require('./login-form.cjs').preparePhone(adapter.page,f,phone);return {before,after:await snapshot()};
 }
 if(mode==='send_once'){
  if(adapter.auditSendDone)throw Error('AUDIT_SEND_ALREADY_ATTEMPTED');adapter.auditSendDone=true;
  const requests=[];const onRequest=r=>{if(!r.url().includes('createLoginCaptcha'))return;let body;try{body=r.postDataJSON();}catch{}requests.push({path:new URL(r.url()).pathname,method:r.method(),bodyKeys:body&&Object.keys(body)});};
  adapter.page.on('request',onRequest);
  try{adapter.smsResult=await require('./sms-state.cjs').send(adapter.page,f);adapter.smsRequested=true;adapter.smsSent=adapter.smsResult.status==='sent';adapter.smsAttemptAt=Date.now();return {result:adapter.smsResult,requests,after:await snapshot()};}finally{adapter.page.off('request',onRequest);}
 }
 throw Error('INVALID_AUDIT_MODE');
}
module.exports={run};
