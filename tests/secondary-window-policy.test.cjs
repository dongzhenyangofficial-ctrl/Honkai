'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {selectSecondaryMonitor, selectNewWindow, verifyLayout} = require('../src/secondary-window-policy.cjs');
const clone = value => structuredClone(value);
const monitors = [
  {device: 'primary', primary: true, work: {x: 0, y: 0, width: 1920, height: 1040}},
  {device: 'left', primary: false, work: {x: -1600, y: -200, width: 1600, height: 900}},
];
const target = {x: -1580, y: -180, width: 1500, height: 800};
function window(id, overrides = {}) {
  return {id, processId: 101, processPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    className: 'Chrome_WidgetWin_1', title: 'a tab', visible: true, minimized: false, maximized: false,
    rect: {x: 80, y: 50, width: 1200, height: 850}, ...overrides};
}
const before = [window('old')];
const after = () => [...clone(before), window('new', {rect: clone(target)})];
const throwsCode = (action, code) => assert.throws(action, error => error.code === code);

test('selects the unique secondary monitor, including negative coordinates', () => {
  assert.deepEqual(selectSecondaryMonitor(monitors), monitors[1]);
});
test('multiple secondary monitors require an explicit existing non-primary device', () => {
  const multiple = [...clone(monitors), {device: 'right', primary: false, work: {x: 1920, y: 0, width: 1280, height: 720}}];
  throwsCode(() => selectSecondaryMonitor(multiple), 'SECONDARY_MONITOR_AMBIGUOUS');
  assert.equal(selectSecondaryMonitor(multiple, 'right').device, 'right');
  for (const device of ['primary', 'missing']) throwsCode(() => selectSecondaryMonitor(multiple, device), 'SECONDARY_MONITOR_AMBIGUOUS');
  throwsCode(() => selectSecondaryMonitor([monitors[0]]), 'SECONDARY_MONITOR_AMBIGUOUS');
});
test('invalid or ambiguous monitor snapshots fail before selection', () => {
  for (const value of [[], null, [monitors[1]], [monitors[0], monitors[0]],
    [{...monitors[0], work: {...monitors[0].work, width: 0}}],
    [{...monitors[0], work: {...monitors[0].work, x: NaN}}]]) {
    throwsCode(() => selectSecondaryMonitor(value), 'INVALID_SNAPSHOT');
  }
});
test('selects a new Chrome window in an existing process; title changes do not imply changed tabs', () => {
  const windows = after(); windows[0].title = 'updated title';
  assert.equal(selectNewWindow(before, windows).id, 'new');
});
test('original windows must all remain at their original rectangle and placement state', () => {
  throwsCode(() => selectNewWindow(before, [window('new')]), 'ORIGINAL_WINDOW_MISSING');
  for (const mutate of [w => w.rect.x++, w => w.rect.y--, w => w.rect.width--, w => w.rect.height++,
    w => {w.minimized = true;}, w => {w.maximized = true;}]) {
    const windows = after(); mutate(windows[0]);
    throwsCode(() => selectNewWindow(before, windows), 'ORIGINAL_WINDOW_CHANGED');
  }
});
test('original window id reused by another process or class is rejected', () => {
  for (const change of [{processId: 202}, {className: 'OtherWindow'}, {processPath: 'C:\\other\\chrome.exe'}]) {
    const windows = after(); Object.assign(windows[0], change);
    throwsCode(() => selectNewWindow(before, windows), 'ORIGINAL_WINDOW_IDENTITY_CHANGED');
  }
});
test('zero or multiple eligible new windows are ambiguous', () => {
  throwsCode(() => selectNewWindow(before, before), 'NEW_WINDOW_AMBIGUOUS');
  throwsCode(() => selectNewWindow(before, [...after(), window('new2')]), 'NEW_WINDOW_AMBIGUOUS');
});
test('invisible, minimized, wrong-class and non-Chrome executable windows are not candidates', () => {
  for (const change of [{visible: false}, {minimized: true}, {className: 'OtherWindow'},
    {processPath: 'C:\\Apps\\electron.exe'}, {processPath: ''}]) {
    const windows = after(); Object.assign(windows[1], change);
    throwsCode(() => selectNewWindow(before, windows), 'NEW_WINDOW_AMBIGUOUS');
  }
  const windows = [...after(), window('dialog', {className: '#32770'})];
  assert.equal(selectNewWindow(before, windows).id, 'new');
});
test('ids normalize numbers without accepting duplicate aliases or malformed snapshots', () => {
  assert.equal(selectNewWindow([window(1)], [window('1'), window(2)]).id, 2);
  for (const windows of [[window(1), window('1')], [window('')], [window(Number.MAX_SAFE_INTEGER + 1)],
    [window('old', {rect: {...target, width: -1}})], [window('old', {visible: undefined})]]) {
    throwsCode(() => selectNewWindow(windows, after()), 'INVALID_SNAPSHOT');
  }
});
test('layout verifies exact expected rectangle and preserves existing windows', () => {
  assert.deepEqual(verifyLayout(before, after(), 'new', target, monitors),
    {verified: true, windowId: 'new', monitorDevice: 'left', rect: target});
  const windows = after(); windows[0].minimized = true;
  throwsCode(() => verifyLayout(before, windows, 'new', target, monitors), 'ORIGINAL_WINDOW_CHANGED');
});
test('layout rejects wrong id and any one-pixel target mismatch', () => {
  throwsCode(() => verifyLayout(before, after(), 'old', target, monitors), 'NEW_WINDOW_ID_MISMATCH');
  for (const key of ['x', 'y', 'width', 'height']) {
    const windows = after(); windows[1].rect[key]++;
    throwsCode(() => verifyLayout(before, windows, 'new', target, monitors), 'TARGET_RECT_MISMATCH');
  }
});
test('secondary work area edges are inclusive, but any one-pixel overflow is rejected', () => {
  const work = monitors[1].work;
  assert.equal(verifyLayout(before, [clone(before[0]), window('new', {rect: clone(work)})], 'new', work, monitors).verified, true);
  for (const changed of [{...work, x: work.x - 1}, {...work, y: work.y - 1},
    {...work, width: work.width + 1}, {...work, height: work.height + 1}]) {
    throwsCode(() => verifyLayout(before, [clone(before[0]), window('new', {rect: changed})], 'new', changed, monitors), 'NEW_WINDOW_OUTSIDE_SECONDARY');
  }
});
test('primary or overlapping secondary placement cannot be called verified', () => {
  const primaryRect = monitors[0].work;
  throwsCode(() => verifyLayout(before, [clone(before[0]), window('new', {rect: primaryRect})], 'new', primaryRect, monitors), 'NEW_WINDOW_OUTSIDE_SECONDARY');
  const mirrored = [...clone(monitors), {...clone(monitors[1]), device: 'mirror'}];
  throwsCode(() => verifyLayout(before, after(), 'new', target, mirrored), 'NEW_WINDOW_OUTSIDE_SECONDARY');
});
test('snapshots are not mutated and returned objects cannot mutate the input', () => {
  const original = clone({monitors, before, windows: after(), target});
  const data = clone(original);
  selectSecondaryMonitor(data.monitors).work.x++;
  selectNewWindow(data.before, data.windows).rect.x++;
  verifyLayout(data.before, data.windows, 'new', data.target, data.monitors).rect.x++;
  assert.deepEqual(data, original);
});
