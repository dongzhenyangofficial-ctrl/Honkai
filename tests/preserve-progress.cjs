const assert = require('node:assert/strict');
const { contracts } = require('../src/preserve-progress.cjs');
const login = { stage: 'login' };
function fixture(labels, changes = {}) {
  return {
    id: 'frame-1', epoch: 'session-1', screenshot: 'fixture.png',
    quality: { usable: true }, viewportStable: true, size: { width: 1440, height: 900 },
    screens: [], targets: labels.map((label, i) => ({ label, source: 'ocr', x: 200, y: 100 + i * 40 })),
    ...changes
  };
}
const allowed = o => contracts(o, login);
const rejected = o => assert.deepEqual(allowed(o), {});

for (const label of ['暂离', '暂时离开', '保存并退出']) {
  const o = fixture(['模拟宇宙', '第一位面', label, '结束并结算']);
  const result = allowed(o);
  assert.deepEqual(Object.keys(result), ['leave_preserving_progress']);
  assert.deepEqual(result.leave_preserving_progress.command, {
    action: 'click', label, intent: 'leave_preserving_progress', requiredLabels: [label, '模拟宇宙']
  });
  assert.deepEqual(result.leave_preserving_progress.expected, ['other_menu', 'loading', 'world']);
  assert.equal(result.leave_preserving_progress.command.x, undefined);
}
for (const preservation of ['保存当前挑战进度', '保留当前进度']) {
  for (const departure of ['暂离', '暂时离开', '离开', '退出']) {
    for (const button of ['确认', '确定']) {
      const o = fixture(['提示', preservation, departure, button, '取消']);
      const result = allowed(o);
      assert.deepEqual(Object.keys(result), ['confirm_preserved_exit']);
      assert.deepEqual(result.confirm_preserved_exit.command.requiredLabels, [preservation, departure, button]);
      assert.deepEqual(result.confirm_preserved_exit.expected, ['loading', 'world']);
    }
  }
}
// A single OCR sentence can contain both semantics, but both must be present.
assert.ok(allowed(fixture(['暂离将保存当前进度', '确认'])).confirm_preserved_exit);
for (const labels of [
  ['提示', '退出', '确认'], ['保存当前进度', '确认'], ['暂离', '确认'],
  ['是否离开模拟宇宙', '确定'], ['模拟宇宙', '确认'],
  ['模拟宇宙', '结束并结算'], ['模拟宇宙', '放弃'], ['模拟宇宙', '终止'],
  ['模拟宇宙', '退出'], ['暂离'], ['第一位面', '立即暂离']
]) rejected(fixture(labels));

for (const danger of [
  '不保存进度', '不会保存当前进度', '不再保存当前进度', '未保存进度', '无法保留进度',
  '不会在本次退出后保存当前进度', '未在本次退出后保留当前挑战进度',
  '没有成功保存当前进度', '保存当前进度失败，请退出重试', '保留当前进度功能无效',
  '保存当前进度已失效', '保存当前进度不会生效', '保留当前进度未成功',
  '禁止退出', '无法通过此按钮离开', '当前不能暂时离开', '不允许退出', '退出失败',
  '不保留进度', '当前进度将丢失', '删除进度', '重置进度', '放弃', '终止', '结束并结算',
  '购买星琼', '消耗开拓力', '补充体力', '使用燃料', '升级角色', '强化遗器',
  '分解光锥', '出售遗器', '兑换材料', '支付信用点', '充值', '培养角色'
]) rejected(fixture(['保存当前进度', '暂离', '确认', danger]));
rejected(fixture(['保存当前进度', '暂离', '确认', '不', '保存进度']));
rejected(fixture(['不会在本次退出后保存当前进度', '退出', '确认']));
rejected(fixture(['保存当前进度失败，请退出重试', '确认']));
rejected(fixture(['保存当前进度', '禁止退出', '确认']));
rejected(fixture(['保存当前进度', '暂离', '确认', '退出不会造成进度丢失']));
rejected(fixture(['不', '不稳定', '保存当前进度', '退出', '确认']));
for (const network of ['不稳定', '网络差', '83ms', '83.5ms', '83MS']) {
  assert.ok(allowed(fixture([network, '保存当前进度', '暂离', '确认'])).confirm_preserved_exit,
    'standalone network status must not negate the preservation claim');
  assert.ok(allowed(fixture([network, '模拟宇宙', '暂离'])).leave_preserving_progress);
}
assert.ok(allowed(fixture(['当前挑战未完成。', '暂离会保存当前进度', '确认'])).confirm_preserved_exit,
  'a previous complete sentence must not negate a later preservation statement');
rejected(fixture(['模拟宇宙', '暂离', '离开会丢失当前进度']));
for (const danger of ['购买', '开拓力补充', '升级', '星琼', '合成']) rejected(fixture(['模拟宇宙', '暂离', danger]));
for (const danger of ['禁止退出', '无法通过此按钮离开', '暂离失败']) rejected(fixture(['模拟宇宙', '暂离', danger]));

const menu = fixture(['模拟宇宙', '暂离']);
assert.ok(allowed(menu).leave_preserving_progress, 'UID is not required inside a gameplay menu');
assert.deepEqual(contracts(menu, { stage: 'commission' }), {});
assert.deepEqual(contracts(menu, {}), {});
for (const changes of [
  { quality: { usable: false } }, { quality: undefined }, { viewportStable: false }, { viewportStable: undefined },
  { size: undefined }, { size: { width: 0, height: 900 } }, { targets: undefined },
  { screens: [{ name: 'loading' }] }, { screens: [{ name: 'notice' }] }
]) rejected({ ...menu, ...changes });
for (const source of ['dom', 'login_dom']) rejected({ ...menu, targets: [...menu.targets, { label: '云游戏', source }] });
for (const change of [
  { source: 'icon' }, { observationId: 'old-frame' }, { epoch: 'other-session' },
  { x: -1 }, { x: 1440 }, { y: 900 }, { x: undefined }
]) rejected({ ...menu, targets: menu.targets.map(t => t.label === '暂离' ? { ...t, ...change } : t) });
rejected({ ...menu, targets: menu.targets.map(t => t.label === '模拟宇宙' ? { ...t, source: 'icon' } : t) });
rejected({ ...menu, targets: [...menu.targets, { label: '暂离', source: 'ocr', x: 400, y: 300 }] });
const confirm = fixture(['保存当前进度', '暂离', '确认']);
rejected({ ...confirm, targets: confirm.targets.map(t => t.label === '保存当前进度' ? { ...t, source: 'icon' } : t) });
rejected({ ...confirm, targets: confirm.targets.map(t => t.label === '确认' ? { ...t, source: 'icon' } : t) });
assert.deepEqual(allowed(structuredClone(menu)), allowed(menu));
const unchanged = structuredClone(confirm); allowed(confirm); assert.deepEqual(confirm, unchanged);

console.log('PASS preserve progress: exact temporary/save departure, explicit preservation confirmation, generic/destructive/resource rejection, clear same-frame OCR and viewport guards, no UID requirement, no spending/free-coordinate actions');
