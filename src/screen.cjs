function classify({ dom, items, size }) {
  const targets = [];
  const screen = name => ({ screens: [{ name, score: 1 }], targets });
  const text = items.map(i => i.text.replace(/\s/g, '')).join('\n');
  for (const i of items) if (i.confidence >= 0.7) targets.push({ label: i.text.replace(/\s/g, ''),
    x: i.box.reduce((s, p) => s + p[0], 0) / 4, y: i.box.reduce((s, p) => s + p[1], 0) / 4, source: 'ocr' });
  if (dom.login) {
    targets.push({ label: '获取验证码', source: 'login_dom' }, { label: '登录', source: 'login_dom' });
    return { ...screen(dom.codeRejected ? 'code_rejected' : dom.smsSent ? 'sms_wait' : 'login'),
      facts: { smsSent: !!dom.smsSent, phoneAvailable: !!dom.phoneAvailable, codeAvailable: !!dom.codeAvailable } };
  }
  if (dom.notice) { targets.push({ label: '我知道了', source: 'dom' }); return screen('notice'); }
  // Queue dialogs have the same backdrop as loading dialogs. Their explicit
  // queue evidence must win so normal queue time never consumes loading limits.
  if (dom.queue) return screen('queue');
  // Cloud dialogs animate in after authentication. Do not act on the home page
  // beneath their backdrop while waiting for a recognized dialog control.
  if (dom.overlay) return screen('loading');
  if (dom.player) {
    if(require('./monthly.cjs').detect({targets}))return screen('monthly');
    if (/连接中断|已中断连接|连接断开/.test(text) && targets.some(t => t.label === '退出游戏')) return screen('disconnected');
    if (/加载失败/.test(text) && /兼容模式/.test(text) && targets.some(t => t.label === '立即切换')) return screen('compatibility_error');
    if (/用户协议|隐私政策/.test(text) && targets.some(t => /^(接受|同意)$/.test(t.label))) return screen('agreement');
    if (targets.some(t => /^(点击进入|点击开始)$/.test(t.label))) return screen('title');
    const uid = /UID[:：]?\d{6,}/i.test(text);
    const chat = targets.some(t => /^Enter$/i.test(t.label) && t.x < size.width * 0.3 && t.y > size.height * 0.65);
    const location = targets.find(t => /[\u4e00-\u9fff]{2,}/.test(t.label) && t.x < size.width * 0.3 && t.y < size.height * 0.15);
    const hotkeys = new Set(targets.filter(t => /^[EQM]$/.test(t.label)).map(t => t.label)).size;
    const slots = new Set(targets.filter(t => /^[1-4]$/.test(t.label)).map(t => t.label)).size;
    const modal = /用户协议|隐私政策|连接断开|连接中断|已中断连接|加载失败|错误码|重新连接|维护中|^提示$|^确认$/m.test(text);
    if (uid && !modal && ((chat && location) || (hotkeys >= 2 && slots >= 2))) {
      return { ...screen('world'), facts: { location: location?.label, uidVisible: true, chat, hotkeys, slots } };
    }
    const content = targets.filter(t => !/^(?:CNPR[0O]D|UID[:：]?\d+|\d+ms$|不稳定$|网络差$)/i.test(t.label));
    if (/正在加载|加载中|检查更新|下载资源|正在连接|准备进入/.test(text) || !content.length) return screen('loading');
    return { screens: [], targets };
  }
  if (dom.loading) return screen('loading');
  if (dom.enter) { targets.push({ label: '进入游戏', source: 'dom' }); return screen('authenticated'); }
  if (dom.start) { targets.push({ label: '开始游戏', source: 'dom' }); return screen('guest'); }
  return { screens: [], targets };
}
module.exports = { classify };
