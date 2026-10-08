// Opt-in live diagnostic: electron scripts/diagnose-lock.cjs
// Uses an isolated local page and the production capture/OCR/power code; no game.
const {app,powerMonitor,powerSaveBlocker}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {chromium}=require('playwright');
const {OcrClient}=require('../src/ocr-client.cjs'),{capture}=require('../src/capture.cjs');
const power=require('../app/task-power.cjs').create(powerSaveBlocker);
const directory=path.resolve('artifacts/verification/locked-session',new Date().toISOString().replace(/[:.]/g,'-'));
let browser,ocr,profile,lockedAt=null,unlocked=false,rows=[],events=[],lastFrame=-1;
async function save(){await fs.writeFile(path.join(directory,'result.json'),JSON.stringify({startedAt,events,rows},null,2));}
const startedAt=new Date().toISOString();
app.whenReady().then(async()=>{
 await fs.mkdir(directory,{recursive:true});profile=await fs.mkdtemp(path.join(os.tmpdir(),'honkai-lock-'));
 const bundled=path.resolve('build/vision/vision-worker/vision-worker.exe');
 if(require('node:fs').existsSync(bundled))process.env.OCR_EXE=bundled;
 power.start();ocr=new OcrClient();
 for(const event of ['lock-screen','unlock-screen','suspend','resume'])powerMonitor.on(event,()=>{
  events.push({at:new Date().toISOString(),event,displayRequired:power.active()});
  if(event==='lock-screen')lockedAt=Date.now();if(event==='unlock-screen'&&lockedAt)unlocked=true;
 });
 try{
  browser=await chromium.launchPersistentContext(profile,{channel:'chrome',headless:false,chromiumSandbox:true,viewport:{width:960,height:600}});
  const page=browser.pages()[0];await page.route('**/*',r=>r.abort());
  await page.setContent('<body style="background:#182b42;color:white;font:40px Arial"><p>LOCK TEST</p><button style="font:32px Arial" onclick="window.clicks++;this.textContent=\'CLICK \'+window.clicks">CLICK 0</button><canvas width="400" height="100"></canvas><script>window.clicks=0;window.framesSeen=0;const c=document.querySelector("canvas").getContext("2d");function tick(){window.framesSeen++;c.fillStyle="#182b42";c.fillRect(0,0,400,100);c.fillStyle="white";c.font="36px Arial";c.fillText("FRAME "+window.framesSeen,10,55);requestAnimationFrame(tick)}tick()</script>');
  const deadline=Date.now()+5*60000;
  while(Date.now()<deadline&&!unlocked){
   const start=Date.now(),idle=powerMonitor.getSystemIdleState(60);
   const file=path.join(directory,`sample-${rows.length}.png`);
   const items=await capture(page,file,ocr,{size:{width:960,height:600},recognize:true});
   const target=items.find(x=>/CLICK/.test(x.text));if(!target)throw Error('OCR_TARGET_MISSING');
   const before=await page.evaluate(()=>({frames:window.framesSeen,clicks:window.clicks}));
   await page.mouse.click(target.box.reduce((n,p)=>n+p[0],0)/4,target.box.reduce((n,p)=>n+p[1],0)/4);
   const after=await page.evaluate(()=>({frames:window.framesSeen,clicks:window.clicks,visibility:document.visibilityState}));
   const row={at:new Date(start).toISOString(),idle,ms:Date.now()-start,frames:after.frames,advanced:after.frames>lastFrame,clicked:after.clicks===before.clicks+1,visibility:after.visibility,displayRequired:power.active()};
   rows.push(row);lastFrame=after.frames;await save();
   console.log(JSON.stringify(row));
   if(rows.length===1)console.log('READY_LOCK_TEST '+directory);
   await new Promise(r=>setTimeout(r,5000));
  }
  const locked=rows.filter(r=>r.idle==='locked');
  console.log(JSON.stringify({finished:true,lockedSamples:locked.length,allPassed:locked.length>0&&locked.every(r=>r.clicked&&r.advanced),events,directory}));
 }catch(e){events.push({at:new Date().toISOString(),error:e.message});console.error(e);process.exitCode=1;}
 finally{await save();ocr?.close();await browser?.close().catch(()=>{});power.stop();if(profile)await fs.rm(profile,{recursive:true,force:true}).catch(()=>{});app.quit();}
}).catch(e=>{console.error(e);power.stop();app.exit(1);});
