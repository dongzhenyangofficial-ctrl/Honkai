// Replays explicitly supplied existing screenshots, with no game connection.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const {OcrClient}=require('../src/ocr-client.cjs');
const {capture}=require('../src/capture.cjs');
(async()=>{
 const files=process.argv.slice(2);assert.ok(files.length,'Supply captured game fixture PNGs');
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const ocr=new OcrClient(),vision=new OcrClient('relic-vision.py');
 const dir=path.resolve('artifacts/verification/capture-vision');await fs.mkdir(dir,{recursive:true});
 const results=[];
 try{
  for(const file of files){
   const png=await fs.readFile(file),width=png.readUInt32BE(16),height=png.readUInt32BE(20);
   const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:2});
   const page=await context.newPage();await page.route('**/*',r=>r.abort());
   await page.setContent(`<style>body{margin:0}img{display:block;width:${width}px;height:${height}px}</style><img src="data:image/png;base64,${png.toString('base64')}">`);
   await page.locator('img').evaluate(img=>img.decode());
   const output=path.join(dir,path.basename(file));await capture(page,output,ocr);
   const before=await vision.read(path.resolve(file)),after=await vision.read(output);
   for(const key of ['speed','auto'])assert.equal(after[key],before[key],`${file}: ${key}`);
   for(const key of ['speedTarget','autoTarget','activityGifts'])assert.deepEqual(after[key],before[key],`${file}: ${key}`);
   results.push({file,before,after});await context.close();
  }
  await fs.writeFile(path.join(dir,'report.json'),JSON.stringify(results,null,2));
  console.log(`PASS capture vision: ${files.length} real screenshot replays preserve speed, auto, target coordinates and activity gifts at 2x DPI`);
 }finally{ocr.close();vision.close();await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
