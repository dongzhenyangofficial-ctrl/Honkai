'use strict';
const SELECTOR = '.user-agreement-dialog';
// Runs in the page. Scope consent to the observed cloud agreement dialog, not
// an arbitrary "accept" button in the page or text behind another modal.
function inspect() {
  const visible = e => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) !== 0;
  };
  const dialogs = [...document.querySelectorAll('.user-agreement-dialog')].filter(visible);
  if (dialogs.length !== 1) return null;
  const dialog = dialogs[0], text = dialog.innerText.replace(/\s/g, '');
  if (!/用户协议/.test(text) || !/隐私政策/.test(text)) return null;
  const buttons = [...dialog.querySelectorAll('button')].filter(visible);
  if (!buttons.some(b => b.textContent.trim() === '拒绝')) return null;
  const accepts = buttons.filter(b => /^(接受|同意)$/.test(b.textContent.trim()) && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  if (accepts.length !== 1) return null;
  const button = accepts[0], r = button.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const hit = document.elementFromPoint(x, y);
  if (!hit || !(hit === button || button.contains(hit))) return null;
  return {label: button.textContent.trim(), x, y, source: 'agreement_dom'};
}
async function target(page) {
  const evidence = await page.evaluate(inspect);
  if (!evidence) return null;
  const locator = page.locator(SELECTOR).filter({visible: true}).getByRole('button', {name: evidence.label, exact: true}).filter({visible: true});
  if (await locator.count() !== 1) return null;
  return {evidence, locator};
}
module.exports = {inspect, target};
