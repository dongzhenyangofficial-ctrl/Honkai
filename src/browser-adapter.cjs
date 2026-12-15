const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID, createHash } = require('node:crypto');
const { OcrClient } = require('./ocr-client.cjs');
const { ACTIONS } = require('./workflow.cjs');
const visible = locator => locator.filter({ visible: true }).first().isVisible().catch(() => false);

class BrowserAdapter {
  constructor(page, directory) {
    this.page = page; this.directory = directory; this.epoch = randomUUID(); this.seq = 0;
    this.taskKey = 'enter-scene';
    this.ocr = new OcrClient(); this.ledger = new Map(); this.latest = null; this.observing = false;
    this.supportsInput = true; this.phone = null; this.code = null; this.smsRequested = false; this.smsSent = false;
  }
  setPhone(phone) { if (!/^1\d{10}$/.test(phone)) throw new Error('INVALID_PHONE'); this.phone = phone; }
  setCode(code) {
    if (!/^\d{6}$/.test(code)) throw new Error('INVALID_CODE');
    if (this.code) throw new Error('CODE_ALREADY_QUEUED');
    this.code = code;
  }
  loginFrame() { return this.page.frames().find(f => f.url().startsWith('https://user.mihoyo.com/login-platform/')); }
  now() { return Date.now(); }
  async wait(ms) { await new Promise(resolve => setTimeout(resolve, ms)); }
  async observe() {
    if (this.observing) throw new Error('OBSERVATION_ALREADY_RUNNING');
    this.observing = true;
    const startedAt=Date.now(),timing={};
    try {
      const page = this.page;
      const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      const frame = this.loginFrame();
      const login = frame ? await visible(frame.getByText('短信登录', { exact: true })) : false;
      const loginText = login ? await frame.locator('body').innerText() : '';
      if (require('./sms-state.cjs').sent(loginText)) {this.smsSent=true;this.smsResult={status:'sent',message:'验证码已发送，请填写本次验证码'};}
      const codeRejected = /验证码[^\n]{0,12}(错误|失效|过期)|验证码不正确/.test(loginText);
      const enter = await visible(page.getByText('进入游戏', { exact: true }));
      if (!login && enter && this.smsRequested) {
        // A later logout must begin a fresh challenge, not reuse the prior SMS state.
        this.smsRequested = false; this.smsSent = false; this.phone = null; this.code = null;
      }
      const start = await visible(page.getByText('开始游戏', { exact: true }));
      const notice = await visible(page.getByText('我知道了', { exact: true }));
      const overlay = await visible(page.locator('.van-overlay'));
      const agreement = await page.evaluate(require('./cloud-agreement.cjs').inspect);
      const body = await page.locator('body').innerText();
      const player = await page.locator('canvas,video').evaluateAll(elements => elements.some(e => {
        const box = e.getBoundingClientRect(); return box.width > 300 && box.height > 200;
      }));
      const dom = { login, enter, start, notice, overlay, player, agreement, smsSent: this.smsSent,
        phoneAvailable: !!this.phone && !this.smsRequested, codeAvailable: !!this.code, codeRejected,
        loading: /游戏启动中|正在检测网络环境|等待时间较长/.test(body), queue: /排队中|前方还有|预计等待/.test(body) };
      const screenshot = path.join(this.directory, 'latest.png');
      const capturedAt=Date.now();
      timing.domMs=capturedAt-startedAt;
      const items = await require('./capture.cjs').capture(page, screenshot, this.ocr, {size, recognize: !agreement && (player || overlay),timing});
      const capturedSize=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
      const viewportStable=size.width===capturedSize.width&&size.height===capturedSize.height;
      const classified = require('./screen.cjs').classify({ dom, items, size });
      const signature = createHash('sha256').update(JSON.stringify({ size, screens: classified.screens,
        text: classified.targets.map(t => t.label).filter(t => !/ms$|^\d+$|CNPROD/i.test(t)) })).digest('hex');
      const observation = { ...classified, id: `${this.epoch}:${++this.seq}`, seq: this.seq,
        epoch: this.epoch, capturedAt,observedAt: Date.now(), signature, screenshot, size, viewportStable, simulation: false,timing, browserMode:this.browserMode,
        domEvidence: {login, enter, start, notice, overlay, player, agreement: !!agreement, loading: dom.loading, queue: dom.queue} };
      const metricsAt=Date.now();
      observation.videoMetrics=await page.evaluate(async()=>{
        const metrics=window.__honkaiVideoMetrics?await Promise.race([window.__honkaiVideoMetrics(),new Promise(r=>setTimeout(()=>r({available:false,reason:'timeout'}),1000))]):{available:false};
        return {...metrics,videos:[...document.querySelectorAll('video')].map(v=>{const q=v.getVideoPlaybackQuality?.();return {width:v.videoWidth,height:v.videoHeight,readyState:v.readyState,totalVideoFrames:q?.totalVideoFrames,droppedVideoFrames:q?.droppedVideoFrames};})};
      }).catch(()=>({available:false}));
      timing.videoMetricsMs=Date.now()-metricsAt;timing.adapterMs=Date.now()-startedAt;
      await fs.writeFile(path.join(this.directory, 'observation.json'), JSON.stringify(observation, null, 2));
      this.latest = observation;
      return observation;
    } finally { this.observing = false; }
  }
  async execute(command) {
    const prior = this.ledger.get(command.id);
    if (prior) return { status: prior === 'applied' ? 'duplicate' : 'uncertain' };
    const spec = ACTIONS[command.action];
    if (!spec || spec.simulationOnly) return { status: 'not_allowed_live' };
    const observation = this.latest;
    if(observation?.viewportStable===false)return {status:'stale'};
    if (command.epoch !== this.epoch || command.observationId !== observation?.id || Date.now() - observation.observedAt > 30000)
      return { status: 'stale' };
    const size = await this.page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    if (size.width !== observation.size.width || size.height !== observation.size.height) return { status: 'stale' };
    const target = observation.targets.find(t => [spec.target, ...(spec.alternatives || [])].includes(t.label));
    if (!target) return { status: 'target_missing' };
    if (target.source === 'dom' && !(await visible(this.page.getByText(target.label, { exact: true })))) return { status: 'stale' };
    this.ledger.set(command.id, 'prepared');
    await fs.appendFile(path.join(this.directory, 'executor.jsonl'), JSON.stringify({ ...command, status: 'prepared' }) + '\n');
    if (command.action === 'request_sms') {
      if (!this.phone || this.smsRequested || this.smsSent) throw new Error('SMS_ALREADY_REQUESTED_OR_PHONE_MISSING');
      const frame = this.loginFrame();
      await require('./login-form.cjs').preparePhone(this.page,frame,this.phone);
      // Mark before clicking: an uncertain delivery must never trigger automatic resend.
      this.smsRequested = true;
      this.smsAttemptAt=Date.now();
      try{this.smsResult=await require('./sms-state.cjs').send(this.page,frame);this.smsSent=this.smsResult.status==='sent';}
      catch(e){this.smsResult={status:'unconfirmed',message:'发送操作未确认，请检查浏览器。60 秒后可手动重试。'};}
      await fs.appendFile(path.join(this.directory,'executor.jsonl'),JSON.stringify({action:'sms_confirmation',status:this.smsResult.status,automaticRetry:false})+'\n');
    } else if (command.action === 'submit_code') {
      if (!this.code) throw new Error('CODE_MISSING');
      const frame = this.loginFrame(), code = this.code;
      this.code = null;
      await require('./login-form.cjs').enter(frame.getByPlaceholder('验证码', { exact: true }),code);
      await frame.getByText('登录', { exact: true }).click({ timeout: 5000 });
    } else if (target.source === 'agreement_dom') {
      const current = await require('./cloud-agreement.cjs').target(this.page);
      if (command.action !== 'accept_agreement' || !current || current.evidence.label !== target.label) return {status: 'stale'};
      try { await current.locator.click({timeout: 1500}); }
      catch (error) {
        if (error.name !== 'TimeoutError' || this.page.isClosed()) throw error;
        this.ledger.set(command.id, 'uncertain');
        await fs.appendFile(path.join(this.directory, 'executor.jsonl'), JSON.stringify({id: command.id,
          action: command.action, status: 'uncertain', reason: 'AGREEMENT_CHANGED_REOBSERVE', at: Date.now()}) + '\n');
        return {status: 'uncertain', reason: 'AGREEMENT_CHANGED_REOBSERVE'};
      }
    } else if (target.source === 'dom') {
      try {
        await this.page.getByText(target.label, { exact: true }).filter({ visible: true }).first().click({ timeout: 1500 });
      } catch (error) {
        // A modal can appear AFTER observation. Never force a click through it or
        // assume the click failed: return to observation before choosing any action.
        if (error.name !== 'TimeoutError' || this.page.isClosed()) throw error;
        this.ledger.set(command.id, 'uncertain');
        await fs.appendFile(path.join(this.directory, 'executor.jsonl'), JSON.stringify({
          id: command.id, action: command.action, status: 'uncertain',
          reason: 'DOM_ACTION_TIMEOUT_REOBSERVE', at: Date.now()
        }) + '\n');
        return { status: 'uncertain', reason: 'DOM_ACTION_TIMEOUT_REOBSERVE' };
      }
    }
    else {
      if (!(target.x >= 0 && target.y >= 0 && target.x < size.width && target.y < size.height)) return { status: 'invalid_coordinates' };
      await this.page.mouse.click(target.x, target.y);
    }
    this.ledger.set(command.id, 'applied');
    await fs.appendFile(path.join(this.directory, 'executor.jsonl'), JSON.stringify({ id: command.id, status: 'applied' }) + '\n');
    return { status: 'applied' };
  }
  close() { this.ocr.close();this.relicVisionWorker?.close(); }
}
module.exports = { BrowserAdapter };
