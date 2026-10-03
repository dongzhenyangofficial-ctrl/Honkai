const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const fs=require('node:fs/promises');
(async()=>{
 const source=await fs.readFile('scripts/browser-host.cjs','utf8');
 assert.match(source,/viewport:null/);assert.doesNotMatch(source,/deviceScaleFactor\s*:/);
 const browser=await chromium.launch({channel:'chrome',headless:false});
 try{
  for(const fixed of [true,false]){
   const context=await browser.newContext(fixed?{viewport:{width:960,height:540},deviceScaleFactor:1}:{viewport:null});
   const page=await context.newPage();
   await page.setContent('<style>body{margin:0}canvas{width:100vw;height:100vh;background:#123456}</style><canvas></canvas>');
   const session=await context.newCDPSession(page),{windowId}=await session.send('Browser.getWindowForTarget');
   const sizes=[];
   for(const bounds of [{width:900,height:700},{width:1500,height:1000}]){
    await session.send('Browser.setWindowBounds',{windowId,bounds});
    await page.waitForTimeout(300);
    const measure=()=>page.evaluate(()=>({width:innerWidth,height:innerHeight,outerWidth,outerHeight}));
    const before=await measure();
    for(let capture=0;capture<5;capture++){
     const png=await page.screenshot({scale:'css'});
     assert.deepEqual(await measure(),before,'repeated screenshots must not resize the page');
     assert.equal(png.readUInt32BE(16),before.width);assert.equal(png.readUInt32BE(20),before.height);
     const canvas=await page.locator('canvas').boundingBox();
     assert.equal(canvas.width,before.width);assert.equal(canvas.height,before.height);
    }
    sizes.push(before);
   }
   if(fixed)assert.equal(sizes[0].width,sizes[1].width,'reproduce pinned viewport');
   else{assert.ok(sizes[1].width>sizes[0].width);assert.ok(sizes[1].height>sizes[0].height);}
   await context.close();
  }
  console.log('PASS native viewport: follows window resize; fixed viewport reproduces fault; CSS screenshots preserve geometry at native DPI');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
