// Upgrade driver methods only at a workflow boundary. Preserve the live page,
// epoch, input state, OCR process and action ledger; never launch a browser here.
module.exports = function upgradeAdapter(adapter) {
  if (adapter?.constructor?.name !== 'BrowserAdapter') return;
  const file = require.resolve('./browser-adapter.cjs');
  delete require.cache[file];
  const { BrowserAdapter } = require(file);
  Object.setPrototypeOf(adapter, BrowserAdapter.prototype);
};
