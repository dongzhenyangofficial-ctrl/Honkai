'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {exit} = require('../src/cloud-session-exit.cjs');
const EXIT_SELECTOR = '.game-menu-fab__list-item--sep + .game-menu-fab__list-item .game-menu-btn';

function fake(config = {}) {
  const events = [], state = {home: !!config.home, menu: !config.collapsed, dialog: !!config.initialFadingDialog, opening: false, fadingAt: null,
    locked:!!config.locked,unlockAt:null};
  let waits = 0;
  const body = {get innerText() {return state.home ? (config.text ?? '免费时长\n剩余：1小时20分钟\n星云币时长\n12分钟') : '云星穹铁道';}};
  const element = (label, options = {}) => ({
    textContent: label, ...options,
    contains(child) {return child?.parent === this;},
    getBoundingClientRect() {
      const box = typeof this.box === 'function' ? this.box() : this.box || {x: 20, y: 20, width: 100, height: 40};
      return {...box, left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height};
    }
  });
  const enter = element(config.enterLabel||'进入游戏', {shown: () => state.home});
  const video = element('', {shown: () => !state.home || !!config.lingeringPlayer, box: {x: 0, y: 0, width: 1280, height: 720}});
  const cancel = element(config.cancel || '继续游戏', {shown: () => state.dialog});
  const prompt = element(config.prompt || '是否确认退出游戏', {shown: () => state.dialog});
  const dialog = element('', {shown: () => state.dialog,
    querySelectorAll(selector) {return selector === 'button.van-dialog__cancel' ? [cancel] : [prompt];}});
  const confirm = element(config.confirmLabel || '退出游戏', {
    shown: () => state.dialog,
    closest() {return config.noDialogRoot ? null : dialog;},
    onClick() {
      if (!config.noHome) state.home = true;
      state.dialog = !!config.fadeWaits;
      if (state.dialog) state.fadingAt = waits;
    }
  });
  const exits = (config.exits || [{}]).map((options, index) => element(options.label ?? '', {
    ...options, name: 'exit-' + index,
    shown: () => options.visible !== false && (state.menu || !!options.offscreenUntilExpanded),
    box: options.offscreenUntilExpanded ? () => ({x: 20, y: state.menu ? 100 : 900, width: 100, height: 40}) : options.box,
    onClick() {state.dialog = true;}
  }));
  const fabs = (config.fabs || [{}]).map((options, index) => element('', {
    ...options, name: 'fab-' + index, shown: () => options.visible !== false,
    onClick() {state.opening = true; state.menu = !config.menuDelayWaits && !config.homeDuringWait;}
  }));
  const document = {body,get pointerLockElement(){return state.locked?video:null;},exitPointerLock(){
    events.push({pointerLockRelease:true});
    if(config.releaseError)throw Error('Pointer lock release failed');
    if(config.refuseUnlock)return;
    if(config.unlockDelayWaits)state.unlockAt=waits+config.unlockDelayWaits;else state.locked=false;
  },elementFromPoint(x, y) {
    if (config.nullHit) return null;
    if (config.overlay) return element('遮挡层');
    const orderedExits = config.exitForeground === undefined ? exits : [exits[config.exitForeground], ...exits.filter((_, i) => i !== config.exitForeground)];
    const candidates = state.dialog ? [confirm] : [...orderedExits, ...fabs];
    const hit = candidates.find(node => {
      if (!node || !node.shown?.()) return false;
      const box = node.getBoundingClientRect();
      return x >= box.left && y >= box.top && x < box.right && y < box.bottom;
    });
    return config.childHit && hit ? {parent: hit} : hit || null;
  }, querySelectorAll(selector) {
    if (selector === 'button,a,span,div') return [enter];
    if (selector === 'canvas,video') return [video];
    if (selector === '.van-dialog') return [dialog];
    throw Error('Unexpected DOM selector: ' + selector);
  }};
  const context = {document, innerWidth: 1280, innerHeight: 720,
    getComputedStyle: node => ({display: (node.shown?.() ?? true) ? 'block' : 'none', visibility: 'visible', opacity: '1'})};
  const evaluate = (fn, extra = {}) => vm.runInNewContext('(' + fn.toString() + ')()', {...context, ...extra});
  function target(node, selector) {
    return {
      async isVisible() {return node.shown?.() ?? true;},
      async boundingBox() {const box = node.getBoundingClientRect(); return {x: box.x, y: box.y, width: box.width, height: box.height};},
      async textContent() {return node.textContent;},
      async click(options) {assert.equal(state.locked,false,'a locked page must never receive a cloud control click');const r=node.getBoundingClientRect();if(options?.position){const x=r.left+options.position.x,y=r.top+options.position.y;assert(x>=0&&x<1280&&y>=0&&y<720,'click must be inside visible viewport');}events.push({selector, name: node.name, label: node.textContent,position:options?.position}); node.onClick?.();},
      async evaluate(fn) {
        const result=vm.runInNewContext('(' + fn.toString() + ')(button)', {...context, button: node});
        if(config.relockAt===selector&&fn.toString().includes('elementFromPoint'))state.locked=true;
        return result;
      }
    };
  }
  const page = {
    url() {return config.url || 'https://sr.mihoyo.com/cloud/';},
    async evaluate(fn) {return evaluate(fn);},
    locator(selector) {
      const nodes = selector === EXIT_SELECTOR ? exits : selector === '.game-menu-fab__btn' ? fabs : selector === 'button.van-dialog__confirm' ? [confirm] : [];
      return {async count() {return nodes.length;}, nth(index) {return target(nodes[index], selector);}};
    },
    async waitForSelector() {if (config.missingConfirm) throw Error('Timeout waiting for confirmation');},
    async screenshot({path: file}) {
      if (config.screenshotFailure) throw Error('Screenshot failed');
      events.push({screenshot: file, dialogVisible: state.dialog}); await fs.writeFile(file, 'fake PNG');
      if (config.leaveHomeDuringScreenshot) state.home = false;
    }
  };
  return {adapter: {page, async wait() {
    waits++;
    if(state.unlockAt!==null&&waits>=state.unlockAt){state.locked=false;state.unlockAt=null;}
    if (state.opening && config.menuDelayWaits && waits >= config.menuDelayWaits) state.menu = true;
    if (state.opening && config.homeDuringWait && waits >= config.homeDuringWait) state.home = true;
    if (state.fadingAt !== null && config.fadeWaits && waits - state.fadingAt >= config.fadeWaits) state.dialog = false;
    if (config.initialFadingDialog && waits >= (config.fadeWaits || 2)) state.dialog = false;
  }}, events, state, waits: () => waits};
}

(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'honkai-cloud-exit-'));
  let count = 0;
  const clicks = mock => mock.events.filter(event => event.selector);
  async function success(name, config, expectedSelectors) {
    const mock = fake(config), result = await exit(mock.adapter, {directory});
    assert.equal(result.verified, true, name);
    assert.deepEqual(clicks(mock).map(event => event.selector), expectedSelectors, name);
    assert.ok((await fs.stat(result.screenshot)).isFile());
    const metadata = JSON.parse(await fs.readFile(result.screenshot.replace(/\.png$/, '.json'), 'utf8'));
    assert.equal(metadata.homeEvidence.enterGameVisible, config.enterLabel!=='开始游戏');
    assert.equal(metadata.homeEvidence.startGameVisible, config.enterLabel==='开始游戏');
    assert.equal(metadata.homeEvidence.playerVisible, false);
    assert.equal(metadata.homeEvidence.exitDialogVisible, false);
    assert.equal(mock.events.find(event => event.screenshot).dialogVisible, false);
    count++;
    return {mock, result, metadata};
  }
  async function failure(name, config, error, maximumClicks) {
    const mock = fake(config);
    await assert.rejects(exit(mock.adapter, {directory}), error, name);
    assert.ok(clicks(mock).length <= maximumClicks, name + ': fails before unsafe follow-up');
    assert.equal(mock.events.filter(event => event.screenshot).length, 0, name + ': never saves verified screenshot');
    count++;
    return mock;
  }
  try {
    const home = await success('already home', {home: true}, []);
    assert.equal(home.result.freeMinutes, 80); assert.equal(home.result.coinMinutes, 12);
    assert.equal(home.metadata.alreadyHome, true);
    await success('guest homepage does not need an in-game exit menu', {home:true,enterLabel:'开始游戏'}, []);
    const unknownTime = await success('no time labels do not invent minutes', {home: true, text: '进入游戏\n账号12345'}, []);
    assert.equal(unknownTime.result.freeMinutes, null); assert.equal(unknownTime.result.coinMinutes, null);
    assert.equal(unknownTime.metadata.durationParseComplete, false);
    await success('expanded menu', {}, [EXIT_SELECTOR, 'button.van-dialog__confirm']);
    const unlocked = await success('locked world releases before opening the collapsed cloud menu', {locked:true,collapsed:true}, ['.game-menu-fab__btn', EXIT_SELECTOR, 'button.van-dialog__confirm']);
    assert.equal(unlocked.mock.events.filter(event=>event.pointerLockRelease).length,1);
    assert.ok(unlocked.mock.events.findIndex(event=>event.pointerLockRelease)<unlocked.mock.events.findIndex(event=>event.selector));
    const asyncUnlocked = await success('asynchronous pointer release waits for a fresh unlocked observation', {locked:true,unlockDelayWaits:3}, [EXIT_SELECTOR, 'button.van-dialog__confirm']);
    assert.equal(asyncUnlocked.mock.waits(),3);
    const fading = await success('home stream is gone while confirmation fades out', {fadeWaits: 3}, [EXIT_SELECTOR, 'button.van-dialog__confirm']);
    assert.equal(fading.mock.waits(), 3);
    const alreadyFading = await success('already home with fading dialog only waits without more clicks', {home: true, initialFadingDialog: true, fadeWaits: 2}, []);
    assert.equal(alreadyFading.mock.waits(), 2);
    const icon = await success('exit is a pure icon with no text', {exits: [{label: ''}]}, [EXIT_SELECTOR, 'button.van-dialog__confirm']);
    assert.equal(clicks(icon.mock)[0].label, '');
    const clones = await success('overlapping clones select foreground hit only', {exits: [{}, {}], exitForeground: 1}, [EXIT_SELECTOR, 'button.van-dialog__confirm']);
    assert.equal(clicks(clones.mock)[0].name, 'exit-1');
    await success('child icon hit belongs to button', {childHit: true}, [EXIT_SELECTOR, 'button.van-dialog__confirm']);
    await success('collapsed menu', {collapsed: true}, ['.game-menu-fab__btn', EXIT_SELECTOR, 'button.van-dialog__confirm']);
    const clipped=await success('mostly hidden left FAB uses visible intersection', {collapsed:true,fabs:[{box:{x:-50,y:170,width:88,height:88}}]}, ['.game-menu-fab__btn',EXIT_SELECTOR,'button.van-dialog__confirm']);
    assert.equal(clicks(clipped.mock)[0].position.x,69);
    await success('mostly hidden right FAB', {collapsed:true,fabs:[{box:{x:1242,y:170,width:88,height:88}}]}, ['.game-menu-fab__btn',EXIT_SELECTOR,'button.van-dialog__confirm']);
    await failure('fully offscreen FAB', {collapsed:true,fabs:[{box:{x:-100,y:170,width:88,height:88}}]}, /MENU_UNAVAILABLE/,0);
    await failure('half-hidden FAB under overlay', {collapsed:true,overlay:true,fabs:[{box:{x:-44,y:170,width:88,height:88}}]}, /MENU_UNAVAILABLE/,0);
    const delayed = await success('menu icon appears after several animation frames', {collapsed: true, menuDelayWaits: 3}, ['.game-menu-fab__btn', EXIT_SELECTOR, 'button.van-dialog__confirm']);
    assert.equal(delayed.mock.waits(), 3);
    const departed = await success('homepage appears during menu expansion', {collapsed: true, homeDuringWait: 2}, ['.game-menu-fab__btn']);
    assert.equal(departed.mock.waits(), 2);
    await success('duplicate hidden and offscreen exit entries', {exits: [
      {visible: false}, {box: {x: 20, y: 900, width: 100, height: 40}}, {}
    ]}, [EXIT_SELECTOR, 'button.van-dialog__confirm']);
    await success('offscreen exit expands fab then rechecks', {collapsed: true, exits: [{offscreenUntilExpanded: true}]}, ['.game-menu-fab__btn', EXIT_SELECTOR, 'button.van-dialog__confirm']);
    await failure('wrong hostname', {url: 'https://sr.mihoyo.com.attacker.example/cloud/'}, /WRONG_PAGE/, 0);
    await failure('insecure scheme', {url: 'http://sr.mihoyo.com/cloud/'}, /WRONG_PAGE/, 0);
    await failure('wrong path', {url: 'https://sr.mihoyo.com/game/'}, /WRONG_PAGE/, 0);
    await failure('two independently hittable visible exits', {exits: [{}, {box: {x: 400, y: 20, width: 100, height: 40}}]}, /AMBIGUOUS_TARGET/, 0);
    await failure('two independently hittable visible fabs', {collapsed: true, fabs: [{}, {box: {x: 400, y: 20, width: 100, height: 40}}]}, /AMBIGUOUS_TARGET/, 0);
    await failure('no visible fab', {collapsed: true, fabs: [{visible: false}]}, /MENU_UNAVAILABLE/, 0);
    const noButton = await failure('no exit after bounded expansion wait', {collapsed: true, exits: []}, /BUTTON_UNAVAILABLE/, 1);
    assert.equal(noButton.waits(), 20);
    assert.equal(clicks(noButton).filter(event => event.selector === '.game-menu-fab__btn').length, 1);
    const delayedAmbiguity = await failure('delayed expansion exposes ambiguous targets immediately', {collapsed: true, menuDelayWaits: 3, exits: [{}, {box: {x: 400, y: 20, width: 100, height: 40}}]}, /AMBIGUOUS_TARGET/, 1);
    assert.equal(delayedAmbiguity.waits(), 3);
    await failure('overlay blocks cloud controls', {overlay: true}, /MENU_UNAVAILABLE/, 0);
    await failure('null top hit rejects cloud controls', {nullHit: true}, /MENU_UNAVAILABLE/, 0);
    const stillLocked = await failure('unreleased pointer lock blocks all cloud clicks after bounded waiting', {locked:true,refuseUnlock:true}, /POINTER_LOCK_RELEASE_TIMEOUT/, 0);
    assert.equal(stillLocked.waits(),20);assert.equal(stillLocked.events.filter(event=>event.pointerLockRelease).length,1);
    await failure('pointer release exception blocks cloud controls', {locked:true,releaseError:true}, /Pointer lock release failed/, 0);
    await failure('lock reacquired before collapsed-menu click is not bypassed', {locked:true,collapsed:true,relockAt:'.game-menu-fab__btn'}, /POINTER_LOCK_REACQUIRED/, 0);
    await failure('lock reacquired before exit-entry click is not bypassed', {locked:true,relockAt:EXIT_SELECTOR}, /POINTER_LOCK_REACQUIRED/, 0);
    await failure('lock reacquired before confirmation blocks only the unsafe follow-up', {locked:true,relockAt:'button.van-dialog__confirm'}, /POINTER_LOCK_REACQUIRED/, 1);
    await failure('wrong cloud dialog prompt', {prompt: '是否确认放弃进度'}, /CONFIRM_MISMATCH/, 1);
    await failure('wrong cloud dialog cancel', {cancel: '取消'}, /CONFIRM_MISMATCH/, 1);
    await failure('confirmation outside verified dialog', {noDialogRoot: true}, /CONFIRM_MISMATCH/, 1);
    await failure('wrong confirm label', {confirmLabel: '确认'}, /CONFIRM_UNAVAILABLE/, 1);
    await failure('confirmation timeout', {missingConfirm: true}, /Timeout/, 1);
    // Advance an isolated test clock so timeout checks do not take 15 seconds.
    const realNow = Date.now; let tick = realNow();
    Date.now = () => (tick += 1000);
    try {
      await failure('exit confirmation never returns home', {noHome: true}, /HOME_TIMEOUT/, 2);
      await failure('enter label plus lingering large player is not home', {home: true, lingeringPlayer: true}, /HOME_TIMEOUT/, 2);
      await failure('guest start plus lingering large player is not home', {home:true,enterLabel:'开始游戏',lingeringPlayer:true}, /HOME_TIMEOUT/, 2);
      await failure('confirmation fade timeout does not click again or save success', {home: true, initialFadingDialog: true, fadeWaits: 100}, /DIALOG_TIMEOUT/, 0);
    } finally {Date.now = realNow;}
    await failure('failed screenshot cannot return verified', {home: true, screenshotFailure: true}, /Screenshot failed/, 0);
    const raced = fake({home: true, leaveHomeDuringScreenshot: true});
    await assert.rejects(exit(raced.adapter, {directory}), /HOME_NOT_VERIFIED/);
    assert.deepEqual(clicks(raced), []);
    const attemptedScreenshot = raced.events.find(event => event.screenshot).screenshot;
    await assert.rejects(fs.stat(attemptedScreenshot.replace(/\.png$/, '.json')), /ENOENT/);
    count++;
    console.log('PASS cloud-session exit: ' + count + ' fake DOM cases; unique visible targets, exact cloud confirmation, homepage/player verification, duration evidence, fail-closed errors');
  } finally {await fs.rm(directory, {recursive: true, force: true});}
})().catch(error => {console.error(error); process.exitCode = 1;});
