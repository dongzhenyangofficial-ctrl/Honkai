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
  const options=browserOptions({HONKAI_BACKGROUND:'1'});
  assert.equal(options.headless,true);
  const profile=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'honkai-background-'));
  const browser=await chromium.launchPersistentContext(profile,options);
  try{
    const page=await browser.newPage();
    assert.deepEqual(page.viewportSize(),{width:1440,height:900});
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
    console.log('PASS: runtime activation guard and offline page-local keyboard/mouse input (not desktop foreground verification)');
  }finally{await browser.close();await fs.rm(profile,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
