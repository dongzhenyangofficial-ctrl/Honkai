const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const keyOf = ([x,y]) => `${x},${y}`;
const sameCells = (a,b) => a.length===b.length && a.every(c=>b.some(d=>keyOf(c)===keyOf(d)));
function rotated(cells, turns) {
  let result=cells.map(c=>[...c]);
  for(let i=0;i<turns;i++) result=result.map(([x,y])=>[-y,x]);
  const mx=Math.min(...result.map(c=>c[0])),my=Math.min(...result.map(c=>c[1]));
  return result.map(([x,y])=>[x-mx,y-my]);
}
async function handle(adapter,input){
  const started=performance.now(), page=adapter.page, id=randomUUID();
  const size=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
  if(input.expectedSize && (size.width!==input.expectedSize.width||size.height!==input.expectedSize.height)) throw Error('VIEWPORT_CHANGED');
  const grid=input.grid, steps=input.steps||[], metrics={actions:[],captures:[],corrections:0};
  if(grid)delete require.cache[require.resolve('./minigame-vision.cjs')];
  const point=p=>{if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.y<0||p.x>=size.width||p.y>=size.height)throw Error('INVALID_POINT');};
  const cellPoint=([x,y])=>({x:grid.x0+grid.dx*x,y:grid.y0+grid.dy*y});
  if(!Array.isArray(steps)||steps.length>100)throw Error('INVALID_STEPS');
  if(grid){
    if(!Number.isInteger(grid.cols)||!Number.isInteger(grid.rows)||grid.cols<1||grid.rows<1||grid.cols>15||grid.rows>15||![grid.x0,grid.y0,grid.dx,grid.dy].every(Number.isFinite)||grid.dx<10||grid.dy<10)throw Error('INVALID_GRID');
    point(cellPoint([0,0]));point(cellPoint([grid.cols-1,grid.rows-1]));
    if(input.specialCells!==undefined&&(!Array.isArray(input.specialCells)||input.specialCells.some(c=>!Array.isArray(c)||c.length!==2||!c.every(Number.isInteger)||c[0]<0||c[1]<0||c[0]>=grid.cols||c[1]>=grid.rows)))throw Error('INVALID_SPECIAL_CELLS');
  }
  for(const step of steps){
    if(['drag','place'].includes(step.type)){point(step.from);if(step.type==='drag')point(step.to);}
    else if(step.type==='click'){point(step);if(step.button&&!['left','right'].includes(step.button))throw Error('INVALID_BUTTON');}
    else if(step.type==='wheel'){point(step);if(!Number.isFinite(step.deltaY)||Math.abs(step.deltaY)>2000)throw Error('INVALID_WHEEL');}
    else if(step.type!=='key'||!['r','Escape','v','f','w','a','s','d'].includes(step.key))throw Error('INVALID_STEP');
    if(step.rotate!==undefined&&(!Number.isInteger(step.rotate)||step.rotate<0||step.rotate>3))throw Error('INVALID_ROTATION');
    if(step.type==='place'){
      if(!grid||!step.id||!['orange','yellow','gray','pink','blue','purple'].includes(step.color)||!Array.isArray(step.cells)||!step.cells.length||step.cells.some(c=>!Array.isArray(c)||c.length!==2||!c.every(Number.isInteger))||!Array.isArray(step.at)||step.at.length!==2||!step.at.every(Number.isInteger))throw Error('INVALID_PLACEMENT');
      if(new Set(step.cells.map(keyOf)).size!==step.cells.length)throw Error('INVALID_PLACEMENT');
      const targets=rotated(step.cells,step.rotate||0).map(([x,y])=>[x+step.at[0],y+step.at[1]]);
      if(targets.some(([x,y])=>x<0||y<0||x>=grid.cols||y>=grid.rows))throw Error('PLACEMENT_OUT_OF_BOUNDS');
    }
  }
  const directory=path.join(require('./data-root.cjs'),'artifacts/minigame');await fs.mkdir(directory,{recursive:true});
  if(input.openPhone){
    await page.bringToFront();
    await page.evaluate(()=>document.exitPointerLock?.());
    await page.waitForFunction(()=>!document.pointerLockElement,{},{timeout:1500});
    await page.evaluate(()=>document.querySelector('.game-player__event-layer')?.focus({preventScroll:true}));
  }
  let lastFrame=null;
  async function capture(){
    const start=performance.now(), before=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
    if(before.width!==size.width||before.height!==size.height)throw Error('VIEWPORT_CHANGED');
    let png=await page.screenshot({scale:'device'});
    const captured=performance.now();
    if(png.readUInt32BE(16)!==size.width||png.readUInt32BE(20)!==size.height){
      const {PNG}=require(path.join(path.dirname(require.resolve('playwright-core/package.json')),'lib/utilsBundle.js'));
      const source=PNG.sync.read(png),target=new PNG({width:size.width,height:size.height});
      for(let y=0;y<size.height;y++)for(let x=0;x<size.width;x++){
        const a=(Math.floor(y*source.height/size.height)*source.width+Math.floor(x*source.width/size.width))*4,b=(y*size.width+x)*4;
        source.data.copy(target.data,b,a,a+4);
      }
      png=PNG.sync.write(target,{deflateLevel:1,filterType:0});
    }
    const after=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
    if(after.width!==size.width||after.height!==size.height)throw Error('VIEWPORT_CHANGED');
    const screenshot=path.join(directory,`${Date.now()}-${id.slice(0,8)}-${metrics.captures.length}.png`);
    await fs.writeFile(screenshot,png);
    const board=grid?require('./minigame-vision.cjs').analyze(png,grid):undefined;
    // Explicitly observed special chips cycle colors, so retain their occupied
    // footprint while still rejecting a missing chip or invalid placement.
    if(board&&input.specialCells){
      const special=new Set(input.specialCells.map(keyOf));
      for(const [x,y] of input.specialCells){
        if(['empty','blocked','selectedInvalid'].includes(board.cells[y][x]))throw Error('SPECIAL_CHIP_CHANGED');
        board.counts[board.cells[y][x]]--;board.cells[y][x]='special';board.counts.special=(board.counts.special||0)+1;
      }
      board.selectedCells=board.selectedCells.filter(c=>!special.has(keyOf(c)));
    }
    metrics.captures.push({ms:performance.now()-start,browserMs:captured-start,processingMs:performance.now()-captured,screenshot});
    return lastFrame={screenshot,board};
  }
  async function drag(from,to){
    point(from);point(to);await page.mouse.move(from.x,from.y);await page.mouse.down();
    try{await wait(90);await page.mouse.move(to.x,to.y,{steps:10});await wait(140);}finally{await page.mouse.up();}
    await wait(260);
  }
  async function rotate(turns){for(let i=0;i<turns;i++){await page.keyboard.down('r');await wait(70);await page.keyboard.up('r');await wait(200);}}
  async function place(step){
    let baseline=(lastFrame||await capture()).board;
    if(baseline.cells.some(row=>row.some(c=>['unknown','selectedInvalid'].includes(c)))||baseline.selectedCells.length){await wait(350);baseline=(await capture()).board;}
    if(baseline.cells.some(row=>row.some(c=>['unknown','selectedInvalid'].includes(c)))||baseline.selectedCells.length)throw Error('BOARD_NOT_READY');
    const targets=rotated(step.cells,step.rotate||0).map(([x,y])=>[x+step.at[0],y+step.at[1]]);
    if(targets.some(([x,y])=>baseline.cells[y][x]!=='empty'))throw Error('PLACEMENT_TARGET_NOT_EMPTY');
    const cache=adapter.minigameCalibration||={};
    const cacheKey=JSON.stringify({size,grid,id:step.id,from:step.from,rotate:step.rotate||0,edge:[step.at[0]===0,step.at[1]===0,Math.max(...targets.map(c=>c[0]))===grid.cols-1,Math.max(...targets.map(c=>c[1]))===grid.rows-1]});
    const offset=cache[cacheKey]||[0,0];
    let aim=[step.at[0]-offset[0],step.at[1]-offset[1]];
    if(aim[0]<0||aim[1]<0||aim[0]>=grid.cols||aim[1]>=grid.rows)aim=[...step.at];
    const verifyBoard=frame=>{
      if(targets.some(([x,y])=>frame.board.cells[y][x]!==step.color))throw Error('PLACEMENT_VERIFICATION_FAILED');
      const targetKeys=new Set(targets.map(keyOf));
      for(let y=0;y<grid.rows;y++)for(let x=0;x<grid.cols;x++)if(!targetKeys.has(`${x},${y}`)&&frame.board.cells[y][x]!==baseline.cells[y][x])throw Error('UNEXPECTED_BOARD_CHANGE');
    };
    const verifyStable=async frame=>{
      try{verifyBoard(frame);return frame;}
      catch(error){await wait(300);frame=await capture();verifyBoard(frame);return frame;}
    };
    const deselect=async()=>{await page.mouse.click(970*size.width/1442,640*size.height/822,{delay:60});await wait(200);};
    await drag(step.from,cellPoint(aim));await rotate(step.rotate||0);
    let frame,selected;
    if(cache[cacheKey]){
      await deselect();frame=await capture();
      try{
        frame=await verifyStable(frame);
        return {id:step.id,at:step.at,rotate:step.rotate||0,verified:true,calibratedOffset:cache[cacheKey],calibrationReused:true};
      }catch(error){
        delete cache[cacheKey];
        if(!['PLACEMENT_VERIFICATION_FAILED','UNEXPECTED_BOARD_CHANGE'].includes(error.message))throw error;
        frame=lastFrame;
        selected=frame.board.selectedCells;
        if(!selected.length)selected=frame.board.cells.flatMap((row,y)=>row.flatMap((color,x)=>color===step.color&&baseline.cells[y][x]==='empty'?[[x,y]]:[]));
        if(selected.length!==step.cells.length)throw error;
      }
    }else{frame=await capture();selected=frame.board.selectedCells;}
    if(selected.length!==step.cells.length){await wait(350);frame=await capture();selected=frame.board.selectedCells;}
    if(selected.length!==step.cells.length&&selected.length>=Math.max(2,Math.ceil(step.cells.length*.6))){
      const shape=rotated(step.cells,step.rotate||0),candidates=[];
      for(const anchor of shape){
        const ox=selected[0][0]-anchor[0],oy=selected[0][1]-anchor[1],cells=shape.map(([x,y])=>[x+ox,y+oy]);
        if(cells.every(([x,y])=>x>=0&&y>=0&&x<grid.cols&&y<grid.rows)&&selected.every(p=>cells.some(q=>keyOf(p)===keyOf(q))))candidates.push(cells);
      }
      if(candidates.length===1)selected=candidates[0];
    }
    if(selected.length!==step.cells.length)throw Error('SELECTED_PIECE_NOT_RECOGNIZED');
    const mx=Math.min(...selected.map(c=>c[0])),my=Math.min(...selected.map(c=>c[1]));
    if(!sameCells(selected.map(([x,y])=>[x-mx,y-my]),rotated(step.cells,step.rotate||0)))throw Error('SELECTED_PIECE_SHAPE_MISMATCH');
    const learnedOffset=[mx-aim[0],my-aim[1]];
    if(!sameCells(selected,targets)){
      const cx=(Math.min(...selected.map(c=>c[0]))+Math.max(...selected.map(c=>c[0])))/2,cy=(Math.min(...selected.map(c=>c[1]))+Math.max(...selected.map(c=>c[1])))/2;
      const anchor=[...selected].sort((a,b)=>(a[0]-cx)**2+(a[1]-cy)**2-((b[0]-cx)**2+(b[1]-cy)**2))[0],destination=[anchor[0]+step.at[0]-mx,anchor[1]+step.at[1]-my];
      await drag(cellPoint(anchor),cellPoint(destination));metrics.corrections++;
    }
    await deselect();
    frame=await capture();
    try{frame=await verifyStable(frame);}
    catch(error){
      if(!['PLACEMENT_VERIFICATION_FAILED','UNEXPECTED_BOARD_CHANGE'].includes(error.message))throw error;
      frame=lastFrame;
      let remaining=frame.board.selectedCells;
      if(remaining.length!==step.cells.length)remaining=frame.board.cells.flatMap((row,y)=>row.flatMap((color,x)=>color===step.color&&baseline.cells[y][x]==='empty'?[[x,y]]:[]));
      const rx=Math.min(...remaining.map(c=>c[0])),ry=Math.min(...remaining.map(c=>c[1]));
      if(remaining.length!==step.cells.length||!sameCells(remaining.map(([x,y])=>[x-rx,y-ry]),rotated(step.cells,step.rotate||0))||Math.abs(rx-step.at[0])+Math.abs(ry-step.at[1])!==1)throw error;
      const occupied=remaining.find(([x,y])=>baseline.cells[y][x]==='empty'&&frame.board.cells[y][x]===step.color);
      if(!occupied)throw error;
      await drag(cellPoint(occupied),cellPoint([occupied[0]+step.at[0]-rx,occupied[1]+step.at[1]-ry]));metrics.corrections++;
      await deselect();frame=await verifyStable(await capture());
    }
    cache[cacheKey]=learnedOffset;
    return {id:step.id,at:step.at,rotate:step.rotate||0,verified:true,calibratedOffset:cache[cacheKey]};
  }
  let error,completed=0;
  try{
    for(const step of steps){
      const start=performance.now();let result;
      if(step.type==='place')result=await place(step);
      else if(step.type==='drag'){await drag(step.from,step.to);await rotate(step.rotate||0);lastFrame=null;}
      else if(step.type==='click'){await page.mouse.click(step.x,step.y,{button:step.button||'left',delay:90});await wait(260);lastFrame=null;}
      else if(step.type==='wheel'){await page.mouse.move(step.x,step.y);await page.mouse.wheel(0,step.deltaY);await wait(300);lastFrame=null;}
      else{await page.keyboard.down(step.key);await wait(Math.min(2000,Math.max(70,Number(step.holdMs)||70)));await page.keyboard.up(step.key);await wait(200);lastFrame=null;}
      metrics.actions.push({type:step.type,ms:performance.now()-start,...result});completed++;
    }
  }catch(e){error=e.message;}
  if(input.settleMs){await wait(Math.min(5000,Math.max(0,Number(input.settleMs)||0)));lastFrame=null;}
  if(!lastFrame||error)await capture();
  metrics.totalMs=performance.now()-started;
  const result={ok:!error,error,completed,size,...lastFrame,metrics};
  await fs.appendFile(path.join(directory,'actions.jsonl'),JSON.stringify({at:Date.now(),id,steps,...result})+'\n');
  return result;
}
module.exports={handle,rotated};
