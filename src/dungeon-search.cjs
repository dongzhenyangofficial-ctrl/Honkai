// Search down from the current position, then back up only after reaching a
// stationary boundary. Category navigation has its own progress state.
function next(c,o){
 const s=Math.min(o.size.width/1264,o.size.height/709),left=(o.size.width-1264*s)/2,top=(o.size.height-709*s)/2;
 const dungeons=o.targets.filter(t=>/之径$/.test(t.label));
 const pane=dungeons.length?'dungeons':'categories';
 const rows=(dungeons.length?dungeons:o.targets.filter(t=>t.x>left+150*s&&t.x<left+440*s&&t.y>top+170*s&&t.y<top+590*s))
  .map(t=>({label:t.label,y:t.y}));
 if(!rows.length)return {reason:'DUNGEON_LIST_UNREADABLE'};
 const search=c.dungeonSearch??={target:c.dungeon};
 if(search.target!==c.dungeon){delete c.dungeonSearch;return next(c,o);}
 const state=search[pane]??={direction:1,unchanged:0};
 if(state.observationId===o.id)return {wait:true};
 const previous=state.rows||[];
 const common=rows.map(t=>[t,previous.find(p=>p.label===t.label)]).filter(([,p])=>p);
 const stationary=common.length>=Math.min(2,rows.length,previous.length)&&common.length>0&&
  common.every(([t,p])=>Math.abs(t.y-p.y)<12*s)&&
  rows.every(t=>previous.some(p=>p.label===t.label));
 state.unchanged=stationary?state.unchanged+1:0;
 state.rows=rows;state.observationId=o.id;
 if(state.unchanged>=3){
  if(state.direction===-1)return {reason:pane==='dungeons'?'DUNGEON_NOT_FOUND':'CAVERN_CATEGORY_NOT_FOUND'};
  state.direction=-1;state.unchanged=0;
 }
 // Eight cloud-game wheel events move about two rows, retaining overlap in
 // the four-row viewport. Observe after every batch, not every wheel event.
 return {command:{action:'scroll',x:left+(pane==='dungeons'?815:295)*s,y:top+450*s,
  delta:state.direction*488,count:8,requiredLabels:['生存索引']}};
}
module.exports={next};
