// These contracts expose only an observed, progress-preserving departure.
// The executor must rebuild them from its fresh observation before clicking.
const MENU_BUTTONS = ['保存并退出', '暂时离开', '暂离'];
const CONFIRM_BUTTONS = ['确认', '确定'];
const NON_GAME_SCREENS = new Set([
  'authenticated', 'guest', 'login', 'sms_wait', 'code_rejected', 'notice',
  'queue', 'loading', 'disconnected', 'agreement', 'compatibility_error', 'title'
]);
const RESOURCE_RISK = /购买|兑换|充值|星琼|古老梦华|开拓力|体力|燃料|补充|强化|升级|培养|分解|丢弃|叠影|出售|合成|信用点|消耗|支付/;
const NETWORK_LABEL = /^(?:不稳定|网络差|\d+(?:\.\d+)?ms)$/i;
// Check a whole sentence, not a fixed character window: OCR can put a long
// modifier between the negation and "保存...进度", or split them into spans.
// Uncertain wording is rejected even if another span makes a positive claim.
const PROGRESS_RISK = /删除|清空|丢失|损失|重置|不可恢复|(?:不|未|无法|禁止|没有)[^。！？!?；;]*(?:保存|保留)|(?:保存|保留)[^。！？!?；;]*(?:失败|无效|失效|(?:不|未|无法)[^。！？!?；;]*(?:成功|生效))/;
const DESTRUCTIVE_CONFIRM = /放弃|结束并结算|终止|取消(?:退出|离开|暂离)/;
const DEPARTURE_RISK = /(?:不|未|禁止|无法|没有)[^。！？!?；;]*(?:暂离|暂时离开|离开|退出)|(?:暂离|暂时离开|离开|退出)[^。！？!?；;]*(?:失败|无效|失效|不可用|被禁用)/;
const PRESERVATION = /(?:保存|保留)[^。！？\n]{0,24}进度/;
const DEPARTURE = /暂离|暂时离开|离开|退出/;
const GAME_CONTEXT = /位面|宇宙|挑战|进度/;

function contracts(o, c) {
  const result = {};
  if (c?.stage !== 'login' || o?.quality?.usable !== true || o.viewportStable !== true) return result;
  const size = o.size;
  if (!Number.isFinite(size?.width) || !Number.isFinite(size?.height) || size.width <= 0 || size.height <= 0) return result;
  if (!Array.isArray(o.targets) || o.targets.some(t => ['dom', 'login_dom'].includes(t.source))) return result;
  if (o.screens?.some(s => NON_GAME_SCREENS.has(s.name))) return result;

  const labels = o.targets.filter(t => typeof t.label === 'string');
  // Network status can precede the dialog in OCR order. Its standalone "不"
  // must not negate the dialog's preservation claim; all other text remains.
  const text = labels.filter(t => !NETWORK_LABEL.test(t.label)).map(t => t.label).join('');
  if (RESOURCE_RISK.test(text) || PROGRESS_RISK.test(text) || DEPARTURE_RISK.test(text)) return result;
  const sameFrame = t => t.source === 'ocr' &&
    (t.observationId === undefined || t.observationId === o.id) &&
    (t.epoch === undefined || t.epoch === o.epoch);
  const ocr = labels.filter(sameFrame);
  const inViewport = t => Number.isFinite(t.x) && Number.isFinite(t.y) &&
    t.x >= 0 && t.y >= 0 && t.x < size.width && t.y < size.height;
  // An exact label must be unique; otherwise label-based execution could hit
  // an explanatory line instead of the observed button.
  const exactButton = names => {
    for (const name of names) {
      const matches = labels.filter(t => t.label === name);
      if (matches.length === 1 && sameFrame(matches[0]) && inViewport(matches[0])) return matches[0];
    }
    return null;
  };
  const confirmationVisible = labels.some(t => CONFIRM_BUTTONS.includes(t.label));
  if (confirmationVisible) {
    // A generic confirmation never inherits permission from an earlier menu.
    if (DESTRUCTIVE_CONFIRM.test(text)) return result;
    const confirm = exactButton(CONFIRM_BUTTONS);
    const preservation = ocr.find(t => PRESERVATION.test(t.label));
    const departure = ocr.find(t => DEPARTURE.test(t.label));
    if (!confirm || !preservation || !departure) return result;
    result.confirm_preserved_exit = {
      command: {
        action: 'click', label: confirm.label, intent: 'confirm_preserved_exit',
        requiredLabels: [preservation.label, departure.label, confirm.label]
      },
      expected: ['loading', 'world'],
      precondition: 'Fresh clear game OCR explicitly says this departure saves or preserves progress; both semantic anchors and the exact confirmation button must remain visible. No destructive or resource-use text.'
    };
    return result;
  }

  const leave = exactButton(MENU_BUTTONS);
  const context = ocr.find(t => GAME_CONTEXT.test(t.label));
  if (leave && context) result.leave_preserving_progress = {
    command: {
      action: 'click', label: leave.label, intent: 'leave_preserving_progress',
      requiredLabels: [leave.label, context.label]
    },
    expected: ['other_menu', 'loading', 'world'],
    precondition: 'Fresh clear game OCR shows this exact temporary-leave or save-and-exit button plus the gameplay/progress context. Inspect the next observation; this click does not authorize a later generic confirmation.'
  };
  return result;
}

module.exports = { contracts };
