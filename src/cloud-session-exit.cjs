'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const EXIT_SELECTOR = '.game-menu-fab__list-item--sep + .game-menu-fab__list-item .game-menu-btn';

function checkCloudPage(page) {
  let url;
  try {url = new URL(page.url());} catch {throw Error('CLOUD_EXIT_INVALID_URL');}
  if (url.protocol !== 'https:' || url.hostname !== 'sr.mihoyo.com' || !/^\/cloud(?:\/|$)/.test(url.pathname)) {
    throw Error('CLOUD_EXIT_WRONG_PAGE');
  }
}
// Executed within the browser. A navigation label alone does not establish that
// a cloud session stopped: the large streamed canvas/video must also be absent.
function readHomepage() {
  const visible = element => {
    const style = getComputedStyle(element), rect = element.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 &&
      rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight;
  };
  const enterGameVisible = [...document.querySelectorAll('button,a,span,div')].some(element =>
    element.textContent?.trim() === '进入游戏' && visible(element));
  const startGameVisible = [...document.querySelectorAll('button,a,span,div')].some(element =>
    element.textContent?.trim() === '开始游戏' && visible(element));
  const playerVisible = [...document.querySelectorAll('canvas,video')].some(element => {
    const rect = element.getBoundingClientRect();
    return visible(element) && rect.width > 300 && rect.height > 200;
  });
  const exitDialogVisible = [...document.querySelectorAll('.van-dialog')].some(dialog =>
    visible(dialog) && [...dialog.querySelectorAll('div,p,span')].some(element =>
      element.textContent?.trim() === '是否确认退出游戏' && visible(element)));
  return {home: (enterGameVisible||startGameVisible) && !playerVisible, enterGameVisible,startGameVisible,playerVisible,exitDialogVisible,
    text: document.body?.innerText || '', size: {width: innerWidth, height: innerHeight}};
}
async function visibleTarget(page, selector, size, label) {
  const locator = page.locator(selector), matches = [];
  for (let index = 0; index < await locator.count(); index++) {
    const target = locator.nth(index);
    if (!await target.isVisible()) continue;
    const box = await target.boundingBox();
    if (!box || box.width <= 0 || box.height <= 0) continue;
    const left = Math.max(0, box.x), top = Math.max(0, box.y);
    const right = Math.min(size.width, box.x + box.width), bottom = Math.min(size.height, box.y + box.height);
    if (right <= left || bottom <= top) continue;
    const x = (left + right) / 2, y = (top + bottom) / 2;
    if (label && (await target.textContent())?.trim() !== label) continue;
    const hit = await target.evaluate(element => {
      const box = element.getBoundingClientRect();
      const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2;
      const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
      const top = document.elementFromPoint(x, y);
      return !!top && (top === element || element.contains(top));
    });
    if (!hit) continue;
    // The cloud FAB rests half outside the viewport. Test AND click the visible
    // intersection, never its clipped centre or a fixed screen coordinate.
    matches.push({click: options => target.click({...options, position: {x: x - box.x, y: y - box.y}}),
      evaluate: fn => target.evaluate(fn)});
  }
  if (matches.length > 1) throw Error('CLOUD_EXIT_AMBIGUOUS_TARGET:' + selector);
  return matches[0] || null;
}
async function releasePointerLock(adapter) {
  const page=adapter.page;
  checkCloudPage(page);
  if (!await page.evaluate(() => !!document.pointerLockElement)) return;
  await page.evaluate(() => document.exitPointerLock());
  // exitPointerLock completes asynchronously. Its return alone does not prove
  // that subsequent cloud controls will receive mouse input.
  for (let attempt=0;attempt<=20;attempt++) {
    checkCloudPage(page);
    if (!await page.evaluate(() => !!document.pointerLockElement)) return;
    if (attempt===20) throw Error('CLOUD_EXIT_POINTER_LOCK_RELEASE_TIMEOUT');
    await adapter.wait(100);
  }
}
async function requireUnlockedCloudPage(page) {
  checkCloudPage(page);
  if (await page.evaluate(() => !!document.pointerLockElement)) throw Error('CLOUD_EXIT_POINTER_LOCK_REACQUIRED');
}
function minutes(text, label) {
  // Keep the units in the match; a coin balance or account number cannot be
  // mistaken for minutes. Missing labels remain null in the evidence record.
  const match = text.match(new RegExp(label + '[^\\d]{0,24}((?:\\d+(?:\\.\\d+)?\\s*(?:小时|分钟|时|分)\\s*){1,2})'));
  if (!match) return null;
  const duration = match[1];
  const hours = duration.match(/(\d+(?:\.\d+)?)\s*(?:小时|时)/);
  const mins = duration.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分)/);
  return (hours ? Number(hours[1]) * 60 : 0) + (mins ? Number(mins[1]) : 0);
}

async function exit(adapter, {directory} = {}) {
  if (typeof directory !== 'string' || !directory) throw Error('CLOUD_EXIT_DIRECTORY_REQUIRED');
  const page = adapter?.page;
  if (!page) throw Error('CLOUD_EXIT_PAGE_REQUIRED');
  checkCloudPage(page);
  let observation = await page.evaluate(readHomepage);
  let alreadyHome = observation.home;
  if (!alreadyHome) {
    await releasePointerLock(adapter);
    observation = await page.evaluate(readHomepage);
    if (!observation.home) await requireUnlockedCloudPage(page);
    let leave = observation.home ? null : await visibleTarget(page, EXIT_SELECTOR, observation.size);
    if (!leave && !observation.home) {
      const fab = await visibleTarget(page, '.game-menu-fab__btn', observation.size);
      if (!fab) throw Error('CLOUD_EXIT_MENU_UNAVAILABLE');
      await requireUnlockedCloudPage(page);
      await fab.click({timeout: 5000});
      // The floating menu expands asynchronously. Toggle it once, then inspect
      // up to twenty fresh frames; another toggle could close it mid-animation.
      for (let attempt = 0; attempt < 20; attempt++) {
        await adapter.wait(250);
        checkCloudPage(page);
        observation = await page.evaluate(readHomepage);
        if (observation.home) break;
        await requireUnlockedCloudPage(page);
        leave = await visibleTarget(page, EXIT_SELECTOR, observation.size);
        if (leave) break;
      }
      if (!leave && !observation.home) throw Error('CLOUD_EXIT_BUTTON_UNAVAILABLE');
    }
    if (!observation.home) {
      await requireUnlockedCloudPage(page);
      await leave.click({timeout: 5000});
      // The browser's cloud-service confirmation must be a single visible button
      // in the same dialog as the exact prompt and "continue game" cancel action.
      await page.waitForSelector('button.van-dialog__confirm', {state: 'visible', timeout: 5000});
      checkCloudPage(page);
      observation = await page.evaluate(readHomepage);
      const confirm = await visibleTarget(page, 'button.van-dialog__confirm', observation.size, '退出游戏');
      if (!confirm) throw Error('CLOUD_EXIT_CONFIRM_UNAVAILABLE');
      const dialog = await confirm.evaluate(button => {
        const root = button.closest('.van-dialog');
        if (!root) return {prompt: false, cancel: false};
        const visible = element => {
          const style = getComputedStyle(element), box = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 && box.width > 0 && box.height > 0;
        };
        return {
          prompt: [...root.querySelectorAll('div,p,span')].some(element =>
            element.textContent?.trim() === '是否确认退出游戏' && visible(element)),
          cancel: [...root.querySelectorAll('button.van-dialog__cancel')].some(element =>
            element.textContent?.trim() === '继续游戏' && visible(element))
        };
      });
      if (!dialog.prompt || !dialog.cancel) throw Error('CLOUD_EXIT_CONFIRM_MISMATCH');
      await requireUnlockedCloudPage(page);
      await confirm.click({timeout: 5000});
      // Repeatedly inspect fresh DOM while the service disconnects the stream.
      const deadline = Date.now() + 15000;
      do {
        checkCloudPage(page);
        observation = await page.evaluate(readHomepage);
        if (observation.home) break;
        if (Date.now() >= deadline) throw Error('CLOUD_EXIT_HOME_TIMEOUT');
        await adapter.wait(250);
      } while (true);
    }
  }
  checkCloudPage(page);
  // Recheck after the transition and immediately before saving exit evidence.
  observation = await page.evaluate(readHomepage);
  if (!observation.home) throw Error('CLOUD_EXIT_HOME_NOT_VERIFIED');
  // The stream may stop before the confirmation's fade-out finishes. Preserve
  // the already-home state and only observe; another click could restart or
  // reopen the session instead of producing a clean completion screenshot.
  const fadeDeadline = Date.now() + 5000;
  while (observation.exitDialogVisible && observation.home) {
    if (Date.now() >= fadeDeadline) throw Error('CLOUD_EXIT_DIALOG_TIMEOUT');
    await adapter.wait(250);
    checkCloudPage(page);
    observation = await page.evaluate(readHomepage);
  }
  if (!observation.home || observation.exitDialogVisible) throw Error('CLOUD_EXIT_HOME_NOT_VERIFIED');
  await fs.mkdir(directory, {recursive: true});
  const stem = path.join(directory, 'cloud-session-exit-' + Date.now() + '-' + randomUUID());
  const screenshot = stem + '.png';
  await page.screenshot({path: screenshot});
  checkCloudPage(page);
  observation = await page.evaluate(readHomepage);
  if (!observation.home || observation.exitDialogVisible) throw Error('CLOUD_EXIT_HOME_NOT_VERIFIED');
  const result = {verified: true, screenshot,
    freeMinutes: minutes(observation.text, '免费时长'), coinMinutes: minutes(observation.text, '星云币时长')};
  await fs.writeFile(stem + '.json', JSON.stringify({...result, observedAt: new Date().toISOString(),
    url: page.url(), alreadyHome, durationParseComplete: result.freeMinutes !== null && result.coinMinutes !== null,
    homeEvidence: {enterGameVisible: observation.enterGameVisible,startGameVisible:observation.startGameVisible,playerVisible: observation.playerVisible,
      exitDialogVisible: observation.exitDialogVisible}}, null, 2));
  return result;
}
module.exports = {exit};
