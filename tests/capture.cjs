const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const engineRoot=process.env.HONKAI_TEST_ENGINE||path.resolve(__dirname,'..');
const {OcrClient}=require(path.join(engineRoot,'src/ocr-client.cjs'));
const {capture}=require(path.join(engineRoot,'src/capture.cjs'));

(async()=>{
 const dir=path.resolve('artifacts/verification/capture-contract');await fs.mkdir(dir,{recursive:true});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const ocr=new OcrClient();
 try{
  for(const deviceScaleFactor of [1,1.5,2]){
   const context=await browser.newContext({viewport:{width:960,height:600},deviceScaleFactor});
   const page=await context.newPage();await page.route('**/*',r=>r.abort());
   await page.setContent('<style>body{margin:0;background:#173452}button{position:absolute;left:320px;top:210px;width:240px;height:80px;font:32px Arial}</style><button onclick="this.textContent=\'DONE\'">START</button>');
   const file=path.join(dir,`dpi-${deviceScaleFactor}.png`);
   const items=await capture(page,file,ocr,{size:{width:960,height:600},recognize:true});
   const png=await fs.readFile(file);assert.equal(png.readUInt32BE(16),960);assert.equal(png.readUInt32BE(20),600);
   const target=items.find(t=>t.text.includes('START'));assert.ok(target,`OCR at ${deviceScaleFactor}x`);
   const x=target.box.reduce((s,p)=>s+p[0],0)/4,y=target.box.reduce((s,p)=>s+p[1],0)/4;
   await page.mouse.click(x,y);assert.equal(await page.locator('button').innerText(),'DONE');
   await assert.rejects(capture(page,file,ocr,{size:{width:100,height:100}}),/VIEWPORT_CHANGED/);
   assert.deepEqual(await fs.readFile(file),png,'rejected capture must retain last valid PNG');
   const output=await capture(page,file,ocr);assert.deepEqual(output,[],'evidence-only capture skips OCR');
   await context.close();
  }
  assert.ok(!(await fs.readdir(dir)).some(n=>n.includes('.raw.png')),'temporary captures cleaned up');
  console.log('PASS capture: 1x/1.5x/2x DPI, PNG dimensions, actual OCR-to-click, evidence-only and stale viewport rejection');
 }finally{ocr.close();await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
