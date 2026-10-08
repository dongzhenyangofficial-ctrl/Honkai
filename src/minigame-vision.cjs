'use strict';

// Playwright already bundles pngjs. Resolve from its package root because its
// public exports intentionally do not expose the internal utility bundle.
const path = require('node:path');
let png;
function pngCodec() {
  if (!png) {
    const root = path.dirname(require.resolve('playwright-core/package.json'));
    png = require(path.join(root, 'lib/utilsBundle.js')).PNG;
    if (!png?.sync?.read || !png?.sync?.write) throw new Error('PNG_CODEC_UNAVAILABLE');
  }
  return png;
}
function decodePNG(buffer) { return pngCodec().sync.read(buffer); }
function encodePNG(image) { return pngCodec().sync.write(image); }

function pixel(image, x, y) {
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return null;
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
}

function classify(rgb) {
  if (!rgb) return 'unknown';
  const [r, g, b] = rgb;
  if(r>125&&b>95&&r-g>25&&b-g>4&&r-b>8)return 'pink';
  if(b>130&&r>80&&b-g>35&&r-g>10&&b-r>15)return 'purple';
  if(b>130&&b-r>40&&b-g>18)return 'blue';
  // Conflicting cells acquire a saturated red fill, unlike orange artwork.
  if (r > 130 && r > g * 1.4 && Math.abs(g - b) < 32) return 'selectedInvalid';
  if (r > 100 && g > 60 && r > g * 1.22 && g > b * 1.08 && r - b > 35) return 'orange';
  if (r > 130 && g > 115 && r < g * 1.23 && g > b * 1.18) return 'yellow';
  if (r > 110 && g > 90 && b > 100 && Math.abs(r - g) < 45 && Math.abs(r - b) < 30) return 'gray';
  if (r > 58 && r < 125 && g < 135 && b - r > 10 && b - g > 8) return 'blocked';
  // Loading/transition frames can be solid black. Requiring the actual dark
  // blue cell luminance keeps those frames from masquerading as an empty board.
  if (r >= 20 && g >= 25 && b >= 30 && r < 65 && g < 75 && b < 85 && g >= r - 3 && b >= g - 3) return 'empty';
  return 'unknown';
}

const cyan = rgb => rgb && rgb[1] > 160 && rgb[2] > 120 && rgb[1] - rgb[0] > 55 && rgb[2] - rgb[0] > 30;
const red = rgb => rgb && rgb[0] > 180 && rgb[1] < 185 && rgb[2] < 185 && rgb[0] - rgb[1] > 60 && Math.abs(rgb[1] - rgb[2]) < 40;
const white = rgb => rgb && rgb[0] > 235 && rgb[1] > 235 && rgb[2] > 218 && Math.abs(rgb[0] - rgb[1]) < 20;

function outline(image, cx, cy, dx, dy) {
  let best = 0, invalid = false;
  // An outline on a shared edge belongs to the cell with the pale inner stroke
  // followed by a cyan/red outer stroke. Cyan alone marks both neighbours and
  // also occurs around the completed board, so it is not sufficient evidence.
  for (const [nx, ny] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    const normal = nx ? dx : dy, tangent = nx ? dy : dx;
    let hits = 0, badHits = 0, samples = 0;
    for (let t = -tangent * .3; t <= tangent * .3; t += 3) {
      samples++;
      let hit = false, bad = false;
      for (let d = normal * .425; d <= normal * .49 && !hit; d += 1) {
        const x = cx + nx * d + ny * t, y = cy + ny * d + nx * t;
        if (!white(pixel(image, x, y))) continue;
        for (let k = 1; k <= 6; k++) {
          const p = pixel(image, x + nx * k, y + ny * k);
          if (cyan(p) || red(p)) { hit = true; bad = red(p); break; }
        }
      }
      if (hit) hits++;
      if (bad) badHits++;
    }
    best = Math.max(best, hits / samples);
    if (badHits / samples >= .25) invalid = true;
  }
  return {selected: best >= .25, confidence: best, invalid};
}

/** Analyze a CSS-pixel screenshot with an explicitly calibrated grid.
 * Returns cell labels, per-cell confidence, selected piece coordinates [x,y],
 * and overall confidence. The latter measures pixel agreement, not scene
 * recognition: callers must avoid settlement/transition screens.
 */
function analyze(pngBuffer, grid) {
  const image = Buffer.isBuffer(pngBuffer) ? decodePNG(pngBuffer) : pngBuffer;
  const {cols, rows, x0, y0, dx, dy} = grid || {};
  if (![cols, rows].every(n => Number.isInteger(n) && n > 0 && n <= 100) ||
      ![x0, y0, dx, dy].every(Number.isFinite) || dx <= 0 || dy <= 0) throw new Error('INVALID_GRID');
  const cells = [], confidence = [], selectedCells = [], selectedInvalidCells = [], selectionConfidence = [];
  const counts = {empty: 0, blocked: 0, orange: 0, yellow: 0, gray: 0,pink:0,blue:0,purple:0, selectedInvalid: 0, unknown: 0};
  let totalConfidence = 0;
  for (let y = 0; y < rows; y++) {
    cells[y] = []; confidence[y] = []; selectionConfidence[y] = [];
    for (let x = 0; x < cols; x++) {
      const cx = x0 + x * dx, cy = y0 + y * dy, votes = {};
      let total = 0;
      for (let sy = -.25; sy <= .2501; sy += .05) for (let sx = -.25; sx <= .2501; sx += .05) {
        const label = classify(pixel(image, cx + sx * dx, cy + sy * dy));
        votes[label] = (votes[label] || 0) + 1; total++;
      }
      let [label, count] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
      const certainty = count / total;
      if (certainty < .55) label = 'unknown';
      cells[y][x] = label; confidence[y][x] = certainty;
      counts[label]++; totalConfidence += label === 'unknown' ? 0 : certainty;
      const edge = outline(image, cx, cy, dx, dy);
      selectionConfidence[y][x] = edge.confidence;
      if (edge.selected || label === 'selectedInvalid') selectedCells.push([x, y]);
      if (label === 'selectedInvalid' || edge.invalid) selectedInvalidCells.push([x, y]);
    }
  }
  return {cells, confidence: totalConfidence / (cols * rows), cellConfidence: confidence,
    selectedCells, selectedInvalidCells, selectionConfidence, counts,
    width: image.width, height: image.height};
}

module.exports = {analyze, decodePNG, readPNG: decodePNG, encodePNG};
