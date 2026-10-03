function create({Notification,open}){
 let seen=new Set(),active=[];
 return {reset(){seen=new Set();active=[];},send(kind){
  if(seen.has(kind))return;seen.add(kind);
  const body={login:'需要填写手机号或验证码，点击打开登录协助。',attention:'任务需要人工处理，点击查看当前状态和运行日志。',failed:'本次任务未完成，点击查看原因与下一次安排。'}[kind];
  try{if(!body||!Notification?.isSupported())return;const n=new Notification({title:'星轨日课',body});active.push(n);n.on('click',()=>open(kind));n.on('close',()=>{active=active.filter(item=>item!==n);});n.show();}catch{/* Notifications must never stop a task. */}
 }};
}
module.exports={create};
