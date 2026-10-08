const fs=require('node:fs'),path=require('node:path');
module.exports=function watch({root,ui,canRestart,restart,refresh,onError}){
 let baseline='',pendingSince=0,running=false;
 function signature(files){return files.map(f=>fs.readFileSync(f,'utf8')).join('\n');}
 const appFiles=['main.cjs','preload.cjs','product.cjs','notifications.cjs','catalog.cjs','catalog-update.cjs','dev-watch.cjs','wake-schedule.cjs','task-power.cjs'].map(f=>path.join(root,'app',f));
 const scriptFiles=fs.readdirSync(path.join(root,'scripts')).filter(f=>f.endsWith('.cjs')).map(f=>path.join(root,'scripts',f));
 let core=signature([...appFiles,...scriptFiles]),view=signature(fs.readdirSync(ui).map(f=>path.join(ui,f)));
 const timer=setInterval(async()=>{
  if(running)return;running=true;
  try{
   const nextCore=signature([...appFiles,...scriptFiles]),nextView=signature(fs.readdirSync(ui).map(f=>path.join(ui,f)));
   const current=nextCore+nextView;
   if(current!==baseline){baseline=current;pendingSince=Date.now();return;}
   if(Date.now()-pendingSince<1000)return;
   if(nextCore!==core){if(canRestart())restart();return;}
   if(nextView!==view&&await refresh())view=nextView;
  }catch(e){onError(e);}finally{running=false;}
 },1000);
 return ()=>clearInterval(timer);
};
