const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
const fs = require('node:fs/promises');

module.exports = async function enterScene({ page, artifacts, report }) {
  const ocrInterval = Number(process.env.OCR_INTERVAL_MS || 5000);
  if (!Number.isFinite(ocrInterval) || ocrInterval < 1000) {
    throw new Error('OCR_INTERVAL_MS must be a finite number of at least 1000 milliseconds.');
  }
  const worker = spawn(process.env.PYTHON || 'python', ['-u', path.join(__dirname, 'ocr.py')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let pending, workerError, stderr = '';
  worker.stderr.on('data', data => { stderr = (stderr + data).slice(-2000); });
  worker.on('error', error => { workerError = error; pending?.reject(error); });
  worker.on('exit', code => { workerError = new Error(`OCR worker exited (${code}): ${stderr}`); pending?.reject(workerError); });
  readline.createInterface({ input: worker.stdout }).on('line', line => {
    try { const result = JSON.parse(line); if (result.error) pending?.reject(new Error(result.error)); else pending?.resolve(result.items); }
    catch (error) { pending?.reject(error); }
  });
  async function readScreen() {
    if (workerError) throw workerError;
    const file = path.join(artifacts, 'scene-current.png');
    await page.screenshot({ path: file, scale: 'css' });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('OCR timed out')), 45000);
      pending = { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } };
      worker.stdin.write(JSON.stringify({ path: file }) + '\n');
    });
  }
  let lastAction = '', actionAt = 0, sceneFrames = 0;
  const deadline = Date.now() + Number(process.env.SCENE_TIMEOUT_MS || 300000);
  try {
    await report('waiting_for_character_scene');
    while (Date.now() < deadline) {
      const items = await readScreen();
      await fs.writeFile(path.join(artifacts, 'scene-ocr.json'), JSON.stringify(items, null, 2));
      const text = items.map(i => i.text.replace(/\s/g, '')).join('\n');
      const find = pattern => items.find(i => i.confidence > 0.7 && pattern.test(i.text.replace(/\s/g, '')));
      const agreement = /用户协议|隐私政策/.test(text);
      const button = agreement ? find(/^(接受|同意)$/) : find(/^(点击进入|点击开始|开始游戏)$/);
      if (button) {
        sceneFrames = 0;
        if (lastAction !== button.text || Date.now() - actionAt > 15000) {
          const x = button.box.reduce((sum, p) => sum + p[0], 0) / 4;
          const y = button.box.reduce((sum, p) => sum + p[1], 0) / 4;
          await report(agreement ? 'accepting_game_agreement' : 'entering_character_scene');
          await page.mouse.click(x, y);
          lastAction = button.text; actionAt = Date.now();
        }
      } else {
        // Require multiple independent in-world HUD features, not merely a rendered frame.
        const uid = /UID[:：]?\d{6,}/i.test(text);
        const hotkeys = items.filter(i => /^[EQM]$/.test(i.text.trim())).length;
        const partySlots = new Set(items.filter(i => /^[1-4]$/.test(i.text.trim())).map(i => i.text.trim())).size;
        const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        const chat = items.some(i => /^Enter$/i.test(i.text.trim()) && i.box[0][0] < size.width * 0.3 && i.box[0][1] > size.height * 0.65);
        const location = items.find(i => /[\u4e00-\u9fff]{2,}/.test(i.text) && i.box[0][0] < size.width * 0.3 && i.box[0][1] < size.height * 0.15);
        // Safe areas such as the party car hide combat hotkeys and the party list.
        const worldHud = (hotkeys >= 2 && partySlots >= 2) || (chat && !!location);
        const scene = uid && worldHud && !/点击进入|用户协议|加载中/.test(text);
        sceneFrames = scene ? sceneFrames + 1 : 0;
        if (sceneFrames >= 2) {
          await page.screenshot({ path: path.join(artifacts, 'character-scene.png'), scale: 'css' });
          await report('character_scene_ready', { evidence: { uidVisible: uid, hotkeys, partySlots, chat, location: location?.text, consecutiveFrames: sceneFrames }, screenshot: 'artifacts/character-scene.png' });
          return;
        }
      }
      // Pause after each completed recognition; no overlapping OCR jobs.
      await new Promise(resolve => setTimeout(resolve, ocrInterval));
    }
    throw new Error('Timed out waiting for the character scene; inspect artifacts/scene-current.png and scene-ocr.json.');
  } finally { worker.kill(); }
};
