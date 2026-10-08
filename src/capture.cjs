const fs = require('node:fs/promises');
const {randomUUID} = require('node:crypto');

// Keep PNG/OCR/mouse coordinates in CSS pixels without asking Chrome to scale
// its displayed surface during capture (visible half-size flashes at 200% DPI).
async function capture(page, file, ocr, {size, recognize = false, timing = {}} = {}) {
  const before = await page.evaluate(() => ({width: innerWidth, height: innerHeight, dpr: devicePixelRatio}));
  if (size && (size.width !== before.width || size.height !== before.height)) throw Error('VIEWPORT_CHANGED');
  const raw = `${file}.${randomUUID()}.raw.png`, normalized = `${raw}.css.png`;
  try {
    const captureStart=Date.now();
    const png = await page.screenshot({path: raw, scale: 'device'});
    timing.screenshotMs=Date.now()-captureStart;
    const after = await page.evaluate(() => ({width: innerWidth, height: innerHeight, dpr: devicePixelRatio}));
    if (before.width !== after.width || before.height !== after.height || before.dpr !== after.dpr) throw Error('VIEWPORT_CHANGED');
    let items = [];
    const processingStart=Date.now();
    if (png.readUInt32BE(16) === before.width && png.readUInt32BE(20) === before.height) {
      if (recognize) items = await ocr.read(raw);
      await fs.rename(raw, file);
    } else {
      items = await ocr.read(raw, {normalize: {width: before.width, height: before.height, output: normalized}, skipOcr: !recognize});
      // Fail closed with an outdated bundled worker instead of exposing device
      // pixel coordinates to callers or silently falling back to flickering.
      const output = await fs.readFile(normalized);
      if (output.readUInt32BE(16) !== before.width || output.readUInt32BE(20) !== before.height) throw Error('CAPTURE_SIZE_MISMATCH');
      await fs.rename(normalized, file);
    }
    timing.normalizeAndOcrMs=Date.now()-processingStart;
    return items;
  } finally {
    await Promise.all([raw, normalized].map(p => fs.rm(p, {force: true}).catch(() => {})));
  }
}
module.exports = {capture};
