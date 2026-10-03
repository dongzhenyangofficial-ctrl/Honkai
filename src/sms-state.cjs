function sent(text){return /重新发送\s*[（(]?\s*\d+|验证码已发送|发送成功|\d+\s*[sS秒]\s*(后|重新|重发|[）)])|\d+\s*秒后重试/.test(text);}
async function confirm(frame,timeout=8000){
 const end=Date.now()+timeout;while(Date.now()<end){const text=await frame.locator('body').innerText();if(sent(text))return {status:'sent',message:'验证码已发送，请填写本次验证码'};const error=text.match(/[^\n]*(?:发送失败|操作频繁|请求频繁|次数过多|手机号不正确|网络异常)[^\n]*/);if(error)return {status:'unconfirmed',message:'发送未确认：'+error[0].slice(0,100)};await new Promise(r=>setTimeout(r,300));}
 return {status:'unconfirmed',message:'未检测到发送成功或倒计时。请检查浏览器是否要求验证；如未收到短信，60 秒后可手动重新发送。'};
}
function responseResult(j){
 if(typeof j.retcode!=='number'||j.retcode===0)return null;
 const message=String(j.message||'未知错误').replace(/\d{6,}/g,'[已隐藏]').slice(0,150);
 return {status:'unconfirmed',serviceCode:j.retcode,message:`验证码服务拒绝请求（${j.retcode}）：${message}。已停止自动发送，请稍后再试。`};
}
async function send(page,frame){
 let failure=null;const listener=async response=>{try{if(new URL(response.url()).pathname.endsWith('/createLoginCaptcha'))failure=responseResult(await response.json());}catch{}};
 page.on('response',listener);
 try{
  await page.bringToFront();await frame.getByRole('button',{name:'获取验证码',exact:true}).click({timeout:5000});
  const end=Date.now()+8000;
  while(Date.now()<end){if(failure)return failure;const text=await frame.locator('body').innerText();if(sent(text))return {status:'sent',message:'验证码已发送，请填写本次验证码'};await new Promise(r=>setTimeout(r,250));}
  return failure||await confirm(frame,1);
 }finally{page.off('response',listener);}
}
module.exports={sent,confirm,responseResult,send};
