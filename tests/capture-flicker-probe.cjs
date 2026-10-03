// Offline diagnostic, never connects to a game or an existing browser profile.
const {chromium}=require('playwright');
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const engineRoot=process.env.HONKAI_TEST_ENGINE||path.resolve(__dirname,'..');
const {OcrClient}=require(path.join(engineRoot,'src/ocr-client.cjs'));
const mode=process.argv[2]||'native';
const directory=path.resolve('artifacts/verification/capture-flicker',mode+(process.env.HONKAI_TEST_ENGINE?'-installed':''));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 await fs.mkdir(directory,{recursive:true});
 const browser=await chromium.launch({channel:'chrome',headless:false,chromiumSandbox:true,
  ignoreDefaultArgs:mode==='legacy'?['--enable-features=CDPScreenshotNewSurface']:[],
  args:['--window-position=0,0','--window-size=1400,900',...(mode==='legacy'?['--disable-features=CDPScreenshotNewSurface']:[])]});
 const ocr=new OcrClient();
 try{
  const context=await browser.newContext(mode==='fixed'?{viewport:{width:1440,height:810},deviceScaleFactor:1}:{viewport:null});
  const page=await context.newPage();
  await page.route('**/*',r=>r.abort());
  await page.setContent(`<title>Offline capture flicker probe</title><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}canvas,video{position:absolute;width:100%;height:100%;inset:0}</style><canvas width="1280" height="720"></canvas><video autoplay muted playsinline></video><script>
   const c=document.querySelector('canvas'),ctx=c.getContext('2d');let n=0;
   function draw(){ctx.fillStyle='#ed20ed';ctx.fillRect(0,0,1280,720);ctx.fillStyle='#102030';ctx.fillRect(100+(n++%500),250,80,80);requestAnimationFrame(draw)}draw();
   document.querySelector('video').srcObject=c.captureStream(60);
   window.sizes=[];function monitor(){const v=document.querySelector('video').getBoundingClientRect();window.sizes.push({at:Date.now(),w:innerWidth,h:innerHeight,dpr:devicePixelRatio,vw:v.width,vh:v.height});requestAnimationFrame(monitor)}monitor();
  </script>`);
  await page.bringToFront();await wait(1500);
  const recorder=spawn(process.env.PYTHON||'python',['tests/capture-display-probe.py',directory,mode==='repaired'?'20':'12'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  recorder.stderr.on('data',b=>process.stderr.write(b));
  const closed=once(recorder,'close');
  await once(recorder.stdout,'data');
  const events=[];
  await wait(2500);
  for(let i=0;i<(mode==='repaired'?24:12);i++){
   const start=Date.now();
   let png;
   if(mode==='repaired'){
    const file=path.join(directory,'latest.png');
    await require(path.join(engineRoot,'src/capture.cjs')).capture(page,file,ocr);
    png=await fs.readFile(file);
   }else png=await page.screenshot({scale:mode==='device'?'device':'css'});
   events.push({start,end:Date.now(),width:png.readUInt32BE(16),height:png.readUInt32BE(20)});
   await wait(220);
  }
  await closed;
  const sizes=await page.evaluate(()=>window.sizes);
  await fs.writeFile(path.join(directory,'events.json'),JSON.stringify({mode,version:browser.version(),events,sizes},null,2));
  const frames=JSON.parse(await fs.readFile(path.join(directory,'display.json'),'utf8'));
  const groups={};for(const f of frames){const key=JSON.stringify(f.bounds);groups[key]=(groups[key]||0)+1;}
  const summary={mode,frames:frames.length,bounds:groups,sizes:[...new Set(sizes.map(s=>`${s.w}x${s.h}@${s.dpr}`))],events};
  await fs.writeFile(path.join(directory,'summary.json'),JSON.stringify(summary,null,2));
  console.log(JSON.stringify(summary,null,2));
  if(mode==='repaired'){
   assert.ok(frames.length>100,'independent recorder must capture enough frames');
   assert.equal(Object.keys(groups).length,1,'displayed canvas must never shrink');
   assert.notEqual(frames[0].bounds,null,'test canvas must be visible');
   assert.ok(events.every(e=>e.width===sizes[0].w&&e.height===sizes[0].h),'output PNGs remain CSS-sized');
  }
 }finally{ocr.close();await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
