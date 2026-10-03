const { chromium } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');

const root = path.resolve(__dirname, '..');
const artifacts = path.join(root, 'artifacts');
const profile = path.join(root, '.browser-workflow');
const timeout = Number(process.env.GAME_TIMEOUT_MS || 180000);
const requireSession = process.argv.includes('--require-session');
const codeFile = path.join(artifacts, 'verification-code.txt');
let context, page, lastState, pendingCode, closed = false;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const visible = locator => locator.isVisible().catch(() => false);
const exact = (scope, text) => scope.getByText(text, { exact: true });

async function report(state, details = {}) {
  const result = { state, time: new Date().toISOString(), ...details };
  await fs.writeFile(path.join(artifacts, 'status.json'), JSON.stringify(result, null, 2));
  if (lastState !== state) console.log(JSON.stringify(result));
  lastState = state;
}

async function screenshot(name) {
  await page.screenshot({ path: path.join(artifacts, name) }).catch(() => {});
}

async function until(check, milliseconds, description) {
  const deadline = Date.now() + milliseconds;
  while (!closed && Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await pause(500);
  }
  throw new Error(closed ? 'Browser closed' : `Timeout: ${description}`);
}

function loginFrame() {
  return page.frames().find(frame => frame.url().startsWith('https://user.mihoyo.com/login-platform/'));
}

async function dismissNotice() {
  const button = exact(page, '我知道了');
  if (await visible(button)) await button.click({ timeout: 3000 });
}

async function waitForCode() {
  await report('awaiting_code', { input: 'Type the six-digit code in stdin, or write artifacts/verification-code.txt.' });
  return until(async () => {
    if (pendingCode) { const code = pendingCode; pendingCode = undefined; return code; }
    const code = await fs.readFile(codeFile, 'utf8').catch(() => '');
    if (/^\d{6}$/.test(code.trim())) { await fs.unlink(codeFile); return code.trim(); }
    return false;
  }, 10 * 60 * 1000, 'waiting for verification code');
}

async function smsLogin(frame) {
  if (requireSession) throw new Error('No saved login session; --require-session forbids sending SMS.');
  const phone = process.env.HONKAI_PHONE;
  if (!/^1\d{10}$/.test(phone || '')) throw new Error('Set HONKAI_PHONE to the phone number.');
  await exact(frame, '短信登录').click();
  await frame.getByPlaceholder('手机号', { exact: true }).fill(phone);
  const checkbox = frame.locator('input[type="checkbox"]');
  if (!(await checkbox.isChecked())) await frame.locator('label.el-checkbox').click();
  // One request only: a timeout must never trigger an automatic SMS resend.
  await exact(frame, '获取验证码').click();
  await until(async () => {
    if (await visible(exact(frame, '同意'))) await exact(frame, '同意').click();
    return /重新发送\s*[（(]?\d+/.test(await frame.locator('body').innerText());
  }, 60000, 'SMS countdown (complete any site verification in the browser)');
  await fs.unlink(codeFile).catch(() => {});
  await report('sms_sent');
  const code = await waitForCode();
  await frame.getByPlaceholder('验证码', { exact: true }).fill(code);
  await exact(frame, '登录').click();
  await until(() => visible(exact(page, '进入游戏')), 60000, 'login success');
}

async function mediaStatus() {
  const media = [];
  for (const frame of page.frames()) {
    const entries = await frame.locator('video').evaluateAll(videos => videos.map(v => ({
      width: v.videoWidth, height: v.videoHeight, readyState: v.readyState,
      currentTime: v.currentTime, paused: v.paused,
      visible: !!(v.getBoundingClientRect().width && v.getBoundingClientRect().height),
      decodedFrames: v.getVideoPlaybackQuality?.().totalVideoFrames || 0,
    }))).catch(() => []);
    media.push(...entries);
  }
  return media;
}

async function canvasStatus() {
  return page.evaluate(() => {
    const canvases = [...document.querySelectorAll('canvas')].map(c => ({
      width: c.width, height: c.height,
      visible: c.getBoundingClientRect().width > 300 && c.getBoundingClientRect().height > 200,
    }));
    // The site's player marks isReady after its CanvasFirstFrame callback.
    // Read only the readiness booleans, never account data from the store.
    const stores = document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?.state.value;
    const playerReady = stores ? Object.values(stores).some(s => s?.isReady === true && s?.isStart === true) : false;
    return { canvases, playerReady };
  });
}

async function hasRenderedPicture() {
  const png = await page.screenshot();
  const fraction = await page.evaluate(async bytes => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const sample = document.createElement('canvas');
    sample.width = 64; sample.height = 36;
    const ctx = sample.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, 64, 36); bitmap.close();
    const pixels = ctx.getImageData(0, 0, 64, 36).data;
    let lit = 0;
    for (let i = 0; i < pixels.length; i += 4) if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 35) lit++;
    return lit / (64 * 36);
  }, [...png]);
  // A connected player can initially show a black frame and the floating menu only.
  return fraction > 0.1;
}

async function main() {
  await fs.mkdir(artifacts, { recursive: true });
  context = await chromium.launchPersistentContext(profile, {
    channel: process.env.BROWSER_CHANNEL || 'chrome', headless: false, viewport: null,
  });
  context.on('close', () => { closed = true; process.exit(0); });
  page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(15000);
  const input = readline.createInterface({ input: process.stdin, terminal: false });
  input.on('line', line => {
    if (/^\d{6}$/.test(line.trim())) pendingCode = line.trim();
    if (line.trim() === ':close') context.close().catch(() => {});
    if (line.trim() === ':capture') screenshot('current.png');
  });
  await report('opening');
  await page.goto('https://sr.mihoyo.com/cloud/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  let clickedStart = false;
  const branch = await until(async () => {
    await dismissNotice();
    if (await visible(exact(page, '进入游戏'))) return 'authenticated';
    const frame = loginFrame();
    if (frame && await visible(exact(frame, '短信登录'))) return 'login_required';
    if (!clickedStart && await visible(exact(page, '开始游戏'))) {
      // The login overlay can appear during the click; inspect state again instead of retrying blindly.
      await exact(page, '开始游戏').click({ timeout: 2000 }).catch(() => {});
      clickedStart = true;
    }
    return false;
  }, 60000, 'recognizing login state');
  await report(branch);
  if (branch === 'login_required') await smsLogin(loginFrame());
  await dismissNotice();
  await exact(page, '进入游戏').click();
  await report('launching', { branch });
  let previousMedia = [], lastCapture = 0;
  await until(async () => {
    const media = await mediaStatus();
    const canvas = await canvasStatus();
    const streaming = media.some((v, i) => v.visible && v.width > 0 && v.height > 0 && v.readyState >= 2 &&
      !v.paused && previousMedia[i] && v.currentTime > previousMedia[i].currentTime);
    previousMedia = media;
    if ((streaming || (canvas.playerReady && canvas.canvases.some(c => c.visible && c.width >= 640 && c.height >= 360))) && await hasRenderedPicture()) {
      await screenshot('game-ready.png');
      await report('game_streaming', { branch, media, canvas, screenshot: 'artifacts/game-ready.png' });
      return true;
    }
    const text = await page.locator('body').innerText();
    const state = text.includes('等待时间较长') ? 'launch_delayed' : /排队|前方还有/.test(text) ? 'queued' : 'launching';
    await report(state, { branch, media, canvas });
    if (Date.now() - lastCapture > 10000) { await screenshot('latest.png'); lastCapture = Date.now(); }
    return false;
  }, timeout, 'waiting for live game video');
  await require('./enter-scene.cjs')({ page, artifacts, report });
  // Keep the same browser and profile open for gameplay or manual logout.
}

main().catch(async error => {
  await report('error', { message: error.message });
  if (page) await screenshot('error.png');
  process.exitCode = 1;
  if (!context) process.exit(1);
  // Preserve the browser on failure so the user can inspect it; do not resend or restart.
});
