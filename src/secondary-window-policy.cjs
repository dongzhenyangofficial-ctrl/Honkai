'use strict';

// Snapshot policy only. No browser, process, display, or window operations.
const copy = value => structuredClone(value);
const fail = (code, message) => { const error = new Error(message); error.code = code; throw error; };

function text(value, label) {
  if (typeof value !== 'string' || !value.trim()) fail('INVALID_SNAPSHOT', `${label} must be nonempty text`);
}
function rect(value, label) {
  if (!value || !['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(value[key]))
      || value.width <= 0 || value.height <= 0
      || !Number.isSafeInteger(value.x + value.width) || !Number.isSafeInteger(value.y + value.height)) {
    fail('INVALID_SNAPSHOT', `${label} must contain integer coordinates and positive dimensions`);
  }
}
function identity(value) {
  if ((typeof value !== 'string' || !value.trim()) && !(Number.isSafeInteger(value) && value > 0)) {
    fail('INVALID_SNAPSHOT', 'Window id must be nonempty text or a positive safe integer');
  }
  return String(value);
}
const sameRect = (a, b) => ['x', 'y', 'width', 'height'].every(key => a[key] === b[key]);
const contains = (outer, inner) => inner.x >= outer.x && inner.y >= outer.y
  && inner.x + inner.width <= outer.x + outer.width
  && inner.y + inner.height <= outer.y + outer.height;

function validateMonitors(monitors) {
  if (!Array.isArray(monitors) || !monitors.length) fail('INVALID_SNAPSHOT', 'Monitor snapshot must be a nonempty array');
  const devices = new Set();
  for (const monitor of monitors) {
    text(monitor?.device, 'Monitor device');
    if (devices.has(monitor.device)) fail('INVALID_SNAPSHOT', 'Duplicate monitor device');
    devices.add(monitor.device);
    if (typeof monitor.primary !== 'boolean') fail('INVALID_SNAPSHOT', 'Monitor primary must be boolean');
    rect(monitor.work, 'Monitor work area');
  }
  if (monitors.filter(monitor => monitor.primary).length !== 1) fail('INVALID_SNAPSHOT', 'Exactly one primary monitor is required');
}

function selectSecondaryMonitor(monitors, device) {
  validateMonitors(monitors);
  let matches;
  if (device !== undefined) {
    text(device, 'Requested monitor device');
    matches = monitors.filter(monitor => monitor.device === device && !monitor.primary);
  } else {
    matches = monitors.filter(monitor => !monitor.primary);
  }
  if (matches.length !== 1) fail('SECONDARY_MONITOR_AMBIGUOUS', 'Select exactly one existing non-primary monitor');
  return copy(matches[0]);
}

function windowMap(windows, label) {
  if (!Array.isArray(windows)) fail('INVALID_SNAPSHOT', `${label} windows must be an array`);
  const result = new Map();
  for (const window of windows) {
    const id = identity(window?.id);
    if (result.has(id)) fail('INVALID_SNAPSHOT', `${label} contains duplicate window ids`);
    rect(window.rect, `${label} window rectangle`);
    if (!['visible', 'minimized', 'maximized'].every(key => typeof window[key] === 'boolean')) {
      fail('INVALID_SNAPSHOT', 'Window visibility and placement states must be boolean');
    }
    if (!Number.isSafeInteger(window.processId) || window.processId <= 0) fail('INVALID_SNAPSHOT', 'Window processId must be a positive safe integer');
    if (typeof window.processPath !== 'string' || typeof window.className !== 'string' || typeof window.title !== 'string') {
      fail('INVALID_SNAPSHOT', 'Window processPath, className, and title must be strings');
    }
    result.set(id, window);
  }
  return result;
}

function selectNewWindow(before, after) {
  const original = windowMap(before, 'Before');
  const current = windowMap(after, 'After');
  for (const [id, window] of original) {
    const next = current.get(id);
    if (!next) fail('ORIGINAL_WINDOW_MISSING', 'An original window disappeared');
    if (next.processId !== window.processId || next.processPath !== window.processPath || next.className !== window.className) {
      fail('ORIGINAL_WINDOW_IDENTITY_CHANGED', 'An original window id no longer identifies the same process and class');
    }
    if (!sameRect(window.rect, next.rect) || window.minimized !== next.minimized || window.maximized !== next.maximized) {
      fail('ORIGINAL_WINDOW_CHANGED', 'An original window moved, resized, or changed placement state');
    }
  }
  const candidates = [...current].filter(([id, window]) => !original.has(id)
    && window.className === 'Chrome_WidgetWin_1' && window.visible && !window.minimized
    && /(?:^|[\\/])chrome\.exe$/i.test(window.processPath)).map(([, window]) => window);
  if (candidates.length !== 1) fail('NEW_WINDOW_AMBIGUOUS', 'Exactly one new visible non-minimized Chrome window is required');
  return copy(candidates[0]);
}

function verifyLayout(before, after, newId, targetRect, monitors) {
  const id = identity(newId);
  rect(targetRect, 'Target rectangle');
  validateMonitors(monitors);
  const window = selectNewWindow(before, after);
  if (identity(window.id) !== id) fail('NEW_WINDOW_ID_MISMATCH', 'The new window does not match the selected id');
  if (!sameRect(window.rect, targetRect)) fail('TARGET_RECT_MISMATCH', 'New window rectangle does not exactly match the target');
  const targets = monitors.filter(monitor => !monitor.primary && contains(monitor.work, window.rect));
  if (targets.length !== 1) fail('NEW_WINDOW_OUTSIDE_SECONDARY', 'New window must fit entirely inside one non-primary work area');
  return {verified: true, windowId: window.id, monitorDevice: targets[0].device, rect: copy(window.rect)};
}

module.exports = {selectSecondaryMonitor, selectNewWindow, verifyLayout};
