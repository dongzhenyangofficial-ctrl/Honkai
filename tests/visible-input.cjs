const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const browserOptions=require('../src/browser-options.cjs');

(async()=>{
  // Runtime modules must never activate the user's desktop window.
  const root=path.join(__dirname,'../src');
  for(const name of await fs.readdir(root)){
    if(name.endsWith('.cjs'))assert.doesNotMatch(await fs.readFile(path.join(root,name),'utf8'),/\.bringToFront\s*\(/,name);
  }
  assert.equal(browserOptions({}).headless,false);
  const options=browserOptions({HONKAI_BACKGROUND:'1',HEADLESS:'1',HONKAI_SECONDARY_BOUNDS:'invalid'});
  assert.equal(options.headless,false);
  const profile=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'honkai-visible-'));
  const browser=await chromium.launchPersistentContext(profile,options);
  try{
    const page=browser.pages()[0] || await browser.newPage();
    assert.equal(page.viewportSize(),null);
    const session=await browser.newCDPSession(page);
    const {bounds}=await session.send('Browser.getWindowForTarget');
    await session.detach();
    assert.ok(['normal','maximized','fullscreen'].includes(bounds.windowState));
    assert.ok(bounds.width>0 && bounds.height>0);
    assert.equal(await page.evaluate(()=>document.visibilityState),'visible');
    await page.route('**/*',route=>route.abort());
    await page.setContent(`<div class="game-player__event-layer" tabindex="0">game</div><script>
      window.keys=[];window.clicks=0;
      const layer=document.querySelector('div');
      layer.onkeydown=e=>keys.push(e.key);layer.onclick=()=>clicks++;
    </script>`);
    page.bringToFront=async()=>{throw Error('WINDOW_ACTIVATION_FORBIDDEN');};
    await page.evaluate(()=>document.querySelector('.game-player__event-layer').focus({preventScroll:true}));
    await page.keyboard.press('Escape');
    await page.locator('.game-player__event-layer').click();
    assert.deepEqual(await page.evaluate(()=>({keys,clicks})),{keys:['Escape'],clicks:1});
    console.log('PASS: visible Chrome, native viewport, offline page-local keyboard and mouse input',bounds.windowState);
  }finally{await browser.close();await fs.rm(profile,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
