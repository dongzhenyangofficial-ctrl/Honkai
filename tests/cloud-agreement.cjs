'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {BrowserAdapter}=require('../src/browser-adapter.cjs');
const {classify}=require('../src/screen.cjs');
const {actions}=require('../src/daily-recovery.cjs');
const {Workflow,newContext}=require('../src/workflow.cjs');
const items=labels=>labels.map((text,i)=>({text,confidence:1,box:[[100,100+i*30],[300,100+i*30],[300,120+i*30],[100,120+i*30]]}));
// Structure and labels observed on 2026-11-27, without account/session data.
const dialog=`<div class="van-overlay"></div><div class="van-dialog user-agreement-dialog">
<h2>用户协议和隐私政策更新提示</h2><p>请阅读用户协议和隐私政策</p>
<button>拒绝</button><button id="accept">接受</button></div>`;
const style=`<style>body{margin:0}button{width:160px;height:44px}.van-overlay{position:fixed;inset:0;background:#0008}.user-agreement-dialog{position:fixed;left:400px;top:250px;width:500px;background:white;padding:20px}canvas{width:1440px;height:900px;display:none}</style>`;

test('recorded agreement OCR remains blocked behind unknown overlays; explicit foreground DOM wins',()=>{
  const base={size:{width:1440,height:900},items:items(['用户协议和隐私政策更新提示','拒绝','接受'])};
  for(const player of [false,true]){
    assert.equal(classify({...base,dom:{overlay:true,player}}).screens[0].name,'loading');
    const o=classify({...base,dom:{overlay:true,player,agreement:{label:'接受',source:'agreement_dom'}}});
    assert.equal(o.screens[0].name,'agreement');assert.equal(o.targets[0].source,'agreement_dom');
    const allowed=actions({...o,size:base.size},{screen:'agreement',labels:o.targets.map(t=>t.label)},{stage:'login'});
    assert.deepEqual(Object.keys(allowed),['accept_agreement']);
  }
  assert.equal(classify({...base,dom:{player:true}}).screens[0].name,'agreement');
});
test('recorded startup logos use bounded loading, but unknown menus or prompts do not',()=>{
  const item=(text,x,y)=>({text,confidence:1,box:[[x-10,y-10],[x+10,y-10],[x+10,y+10],[x-10,y+10]]});
  const footer=item('PR0DWin4.7.0_D17006872_A17006872_L17006872',200,841);
  const frame=items=>classify({dom:{player:true},items,size:{width:1440,height:900}});
  for(const labels of [['miHoYo','TECHOTAKUSSAVETHEWORLD'],['崩坏']]){
    const base=[footer,...labels.map((s,i)=>item(s,720,400+i*50))];
    assert.equal(frame(base).screens[0].name,'loading');
    for(const extra of ['维护中','确认','购买','无法连接服务器'])assert.equal(frame([...base,item(extra,720,600)]).screens.length,0);
  }
  assert.equal(frame([footer,item('崩坏',50,40)]).screens.length,0,'a menu label is not a centred startup logo');
  for(const recorded of require('./fixtures/cloud-entry-20261127.json').slice(1)){
    const replay=recorded.targets.map(t=>item(t.label,t.x,t.y));
    assert.equal(classify({dom:recorded.domEvidence,items:replay,size:recorded.size}).screens[0].name,'loading',recorded.source);
  }
});

test('real headless DOM: agreement, negative cases, stale execution and full entry transition',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'honkai-agreement-'));
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:900}}),page=await context.newPage();
  await page.route('**/*',r=>r.abort());
  const adapter=new BrowserAdapter(page,dir);
  let reads=0;
  adapter.ocr.read=async()=>{reads++;const stage=await page.evaluate(()=>document.body.dataset.stage);
    if(stage==='world')return [
      {text:'模拟车厢',confidence:1,box:[[10,10],[100,10],[100,40],[10,40]]},
      {text:'Enter',confidence:1,box:[[10,800],[100,800],[100,830],[10,830]]},
      ...items(['UID:100000001'])];
    return items(stage==='title'?['点击进入']:['用户协议和隐私政策更新提示','拒绝','接受']);};
  try{
    await page.setContent(style+dialog);
    let o=await adapter.observe();
    assert.equal(o.screens[0].name,'agreement');assert.equal(reads,0,'web consent must not depend on video or OCR');
    assert.equal(o.domEvidence.agreement,true);
    const cmd=()=>({id:require('node:crypto').randomUUID(),action:'accept_agreement',epoch:adapter.epoch,observationId:adapter.latest.id});
    await page.evaluate(()=>{document.querySelector('#accept').disabled=true;});
    assert.equal((await adapter.execute(cmd())).status,'stale');
    for(const variant of ['disabled','hidden','covered','ambiguous','unrelated','missing-reject']){
      await page.setContent(style+dialog);
      await page.evaluate(v=>{
        const d=document.querySelector('.user-agreement-dialog'),a=document.querySelector('#accept');
        if(v==='disabled')a.disabled=true;
        if(v==='hidden')d.style.display='none';
        if(v==='covered'){const e=document.createElement('div');e.style='position:fixed;inset:0;z-index:999;background:black';document.body.append(e);}
        if(v==='ambiguous')d.append(a.cloneNode(true));
        if(v==='unrelated')d.querySelector('h2').textContent='购买确认',d.querySelector('p').textContent='购买资源';
        if(v==='missing-reject')d.querySelector('button').remove();
      },variant);
      o=await adapter.observe();assert.notEqual(o.screens[0]?.name,'agreement',variant);
      assert.equal(o.screens[0]?.name,'loading',variant);
    }
    // Exercise the actual Workflow + BrowserAdapter, not just classifier labels.
    await page.setContent(style+`<button id="enter">进入游戏</button><canvas></canvas><script>
      window.accepts=0;window.enters=0;
      enter.onclick=()=>{enter.remove();document.body.insertAdjacentHTML('beforeend',${JSON.stringify(dialog)});accept.onclick=()=>{window.accepts++;document.querySelector('.user-agreement-dialog').remove();document.querySelector('.van-overlay').remove();document.body.dataset.stage='title';document.querySelector('canvas').style.display='block';};};
      document.querySelector('canvas').onclick=()=>{window.enters++;document.body.dataset.stage='world';};
    </script>`);
    const result=await new Workflow({adapter,context:newContext('enter_scene',{scope:'live',epoch:adapter.epoch}),config:{pollMs:10,totalMs:15000,maxAgentCalls:0}}).run();
    assert.equal(result.status,'completed',result.error);assert.equal(result.agentCalls,0);
    assert.deepEqual(await page.evaluate(()=>[window.accepts,window.enters]),[1,1]);
    // A cloud error without video still receives OCR, rather than empty labels.
    await page.setContent(style+'<div class="van-overlay">加载失败</div>');
    adapter.ocr.read=async()=>items(['加载失败，开拓者可以尝试开启兼容模式后重新启动游戏','立即切换']);
    assert.equal((await adapter.observe()).screens[0].name,'compatibility_error');
  }finally{adapter.close();await browser.close();await fs.rm(dir,{recursive:true,force:true});}
});
