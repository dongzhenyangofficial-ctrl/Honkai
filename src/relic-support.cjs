// Select the named friend's entry first, then verify the character detail before joining.
function next(c,o){
 const state=c.support||={phase:'open',scrolls:0},labels=o.targets.map(t=>t.label);
 const click=label=>({action:'click',label,requiredLabels:[label],intent:'support_step'});
 const owner=o.targets.find(t=>/^zzz(?:$|[（(\s])/i.test(t.label)&&t.x<o.size.width*.55);
 const exit=()=>{state.phase='done';state.result='own_team';return {action:'key',key:'Escape',intent:'support_exit'};};
 if(state.phase==='done'){
  if(state.result!=='zzz_silver_wolf')return {action:'key',key:'Escape',intent:'support_exit'};
  // Recover old persisted states which claimed success before confirmation was sent.
  state.phase='verify';if(c.retryCounts)delete c.retryCounts['roster:support_confirm'];
 }
 if(state.phase==='open'){
  state.phase='search';
  if(!owner&&labels.includes('角色列表')&&labels.includes('支援角色'))return click('支援角色');
 }
 if(['verify','confirming'].includes(state.phase)){
  const wolf=o.targets.find(t=>/^银狼(?:$|\s|LV\.|等级)/i.test(t.label)&&t.x>o.size.width*.55);
  const join=labels.find(t=>['确认','入队','加入队伍'].includes(t));
  if(wolf&&join){state.phase='confirming';state.result='zzz_silver_wolf';return {...click(join),intent:'support_confirm',requireSupportSelected:true,requiredLabels:[join,wolf.label,'支援角色']};}
  return exit();
 }
 if(owner){state.owner=owner.label;state.phase='verify';return click(owner.label);}
 const signature=o.targets.filter(t=>t.x<o.size.width*.55).map(t=>t.label+':'+Math.round(t.y/10)).join('|');
 if(state.scrolls>=8||state.signature===signature)return exit();
 state.signature=signature;state.scrolls++;
 return {action:'scroll',x:o.size.width*.25,y:o.size.height*.55,delta:450,count:4,intent:'support_step'};
}
function selected(o){
 const wolf=o.targets.find(t=>/^银狼(?:$|\s|LV\.|等级)/i.test(t.label)&&t.x>o.size.width*.55);
 return !!wolf&&o.targets.some(t=>t.label==='支援'&&Math.abs(t.x-wolf.x)<o.size.width*.12&&t.y>wolf.y&&t.y-wolf.y<o.size.height*.1);
}
module.exports={next,selected};
