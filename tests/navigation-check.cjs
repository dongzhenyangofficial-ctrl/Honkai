const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {chromium}=require('playwright');
const {eligible,unchanged}=require('../src/navigation-check.cjs');
const {capture}=require('../src/capture.cjs'),{OcrClient}=require('../src/ocr-client.cjs');
(async()=>{
 const dir=path.resolve('artifacts/verification/navigation-check');await fs.mkdir(dir,{recursive:true});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const ocr=new OcrClient(),vision=new OcrClient('relic-vision.py');
 try{
  const page=await browser.newPage({viewport:{width:960,height:600},deviceScaleFactor:1});
  await page.route('**/*',r=>r.abort());
  await page.setContent('<style>body{margin:0;background:#173452}button{position:absolute;left:320px;top:210px;width:240px;height:80px;font:32px Arial}</style><button>START</button>');
  const file=path.join(dir,'original.png'),timing={};
  await capture(page,file,ocr,{recognize:true,timing});
  // Measure again after OCR initialization to avoid comparing only cold startup.
  await capture(page,file,ocr,{recognize:true,timing});
  assert.ok(timing.screenshotMs>=0);assert.ok(timing.normalizeAndOcrMs>=0);
  const o={capturedAt:Date.now()-5000,observedAt:Date.now(),screenshot:file,size:{width:960,height:600},targets:[{label:'委托',source:'ocr',x:440,y:250}]};
  const input={action:'click',label:'委托',requiredLabels:['委托']};
  const adapter={page,directory:dir,ocr,relicVisionWorker:vision};
  assert.equal(eligible(input,o),true);
  assert.equal(eligible({...input,label:'领取奖励'},o),false);
  assert.equal(eligible({...input,label:'开始挑战'},o),false);
  for(const [label,intent]of [['支援','support_open'],['支援角色','support_step'],['ZZZ','support_step']]){
   const frame={...o,targets:[{...o.targets[0],label}]};
   assert.equal(eligible({action:'click',label,intent,requiredLabels:[label]},frame),true);
  }
  assert.equal(eligible({...input,label:'确认',intent:'support_confirm'},o),false);
  assert.equal(eligible({...input,label:'领取',intent:'support_step'},o),false);
  assert.equal(eligible({...input,rewardDismiss:true},o),false);
  assert.equal(eligible(input,{...o,observedAt:Date.now()-2000}),false);
  assert.equal(eligible(input,{...o,capturedAt:Date.now()-20000}),false);
  assert.equal(eligible(input,{...o,viewportStable:false}),false);
  // Warm the image worker, then measure the complete lightweight check.
  await vision.read(file,{compare:file,points:[{x:440,y:250}]});o.observedAt=Date.now();
  const start=Date.now();assert.equal(await unchanged(adapter,input,o),true);const lightweightMs=Date.now()-start;
  await page.locator('button').evaluate(el=>el.textContent='OTHER');o.observedAt=Date.now();
  assert.equal(await unchanged(adapter,input,o),false,'changed target must trigger full OCR');
  await page.locator('button').evaluate(el=>el.textContent='START');
  await page.evaluate(()=>document.body.style.background='#eeeeee');o.observedAt=Date.now();
  assert.equal(await unchanged(adapter,input,o),false,'changed page with same target must trigger full OCR');
  await page.evaluate(()=>document.body.style.background='#173452');
  await page.evaluate(()=>{const el=document.createElement('div');el.className='van-overlay';el.style='position:fixed;inset:0;background:#0008';document.body.append(el);});o.observedAt=Date.now();
  assert.equal(await unchanged(adapter,input,o),false,'overlay must trigger full OCR');
  await page.locator('.van-overlay').evaluate(el=>el.remove());await page.setViewportSize({width:980,height:600});o.observedAt=Date.now();
  assert.equal(await unchanged(adapter,input,o),false,'resized viewport must trigger full OCR');
  console.log('PASS navigation: unchanged frame reuse, changed target/overlay/resize rejection, critical actions excluded',JSON.stringify({lightweightMs,captureAndOcr:timing}));
 }finally{ocr.close();vision.close();await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
