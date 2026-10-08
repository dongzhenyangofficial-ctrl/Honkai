'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {analyze, decodePNG, encodePNG} = require('../src/minigame-vision.cjs');

const grid = {cols: 7, rows: 1, x0: 50, y0: 50, dx: 80, dy: 80};
const image = {width: 580, height: 100, data: Buffer.alloc(580 * 100 * 4, 255)};
const colors = [[43, 50, 56], [81, 84, 105], [252, 188, 155], [255, 230, 152], [180, 165, 172], [240, 155, 149], [45, 140, 80]];
function rect(x0, y0, x1, y1, color) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = (y * image.width + x) * 4;
    image.data.set([...color, 255], i);
  }
}
rect(0, 0, image.width - 1, image.height - 1, [35, 45, 55]);
for (let x = 0; x < colors.length; x++) rect(16 + x * 80, 16, 84 + x * 80, 84, colors[x]);
// A selected orange cell borders the blocked neighbour. Its white inner stroke
// precedes its cyan outer stroke, so the neighbouring cell must not be selected.
rect(168, 22, 169, 78, [54, 245, 205]);
rect(172, 22, 174, 78, [254, 252, 230]);
const buffer = encodePNG(image);
const decoded = decodePNG(buffer);
assert.equal(decoded.width, image.width);
assert.deepEqual(decoded.data, image.data);
const result = analyze(buffer, grid);
assert.deepEqual(result.cells[0], ['empty', 'blocked', 'orange', 'yellow', 'gray', 'selectedInvalid', 'unknown']);
assert.deepEqual(result.selectedCells, [[2, 0], [5, 0]]);
assert.deepEqual(result.selectedInvalidCells, [[5, 0]]);
assert.ok(result.confidence > .8 && result.confidence < 1);
assert.throws(() => analyze(buffer, {...grid, dx: 0}), /INVALID_GRID/);
assert.throws(() => analyze(buffer, {...grid, rows: 1.5}), /INVALID_GRID/);
assert.equal(analyze(buffer, {...grid, x0: -1000}).counts.unknown, 7);

const home = process.env.HONKAI_HOME || (process.env.APPDATA && path.join(process.env.APPDATA, 'StarRailDaily/engine'));
const fixtures = home && path.join(home, 'artifacts/minigame');
const oldGrid = {cols: 5, rows: 5, x0: 557, y0: 232, dx: 83.3, dy: 83.4};
const newGrid = {cols: 6, rows: 5, x0: 549, y0: 259, dx: 69.7, dy: 70};
const cases = [
  ['1791083178600', newGrid, {unknown: 30, empty: 0}, []],
  ['1791084783056', newGrid, {empty: 29, blocked: 1}, []],
  ['1791084886269', newGrid, {orange: 4, blocked: 1}, [[0, 0], [1, 0], [0, 1], [1, 1]]],
  ['1791083136888', oldGrid, {orange: 24, blocked: 1}, [[3, 3], [1, 4], [2, 4], [3, 4]]],
  ['1791083147413', oldGrid, {orange: 24, blocked: 1}, []],
  ['1791083361438', oldGrid, {yellow: 24, blocked: 1}, [[4, 1], [4, 2], [4, 3], [4, 4]]],
  ['1791083079252', oldGrid, {selectedInvalid: 1}, [[0, 0], [1, 0], [1, 1], [1, 2]]],
  ['1791083126354', oldGrid, {selectedInvalid: 4}, [[2, 2], [0, 3], [1, 3], [2, 3]]],
  ['1791083309758', oldGrid, {yellow: 12}, [[0, 1], [0, 2], [1, 2], [2, 2]]],
  ['1791083340737', oldGrid, {selectedInvalid: 3}, [[1, 1], [2, 1], [3, 1], [3, 2]]],
  ['1791083350889', oldGrid, {selectedInvalid: 3}, [[2, 1], [2, 2], [2, 3], [2, 4]]],
];
let checked = 0;
for (const [name, calibration, counts, selected] of cases) {
  const filename = fixtures && path.join(fixtures, name + '.png');
  if (!filename || !fs.existsSync(filename)) continue;
  const board = analyze(fs.readFileSync(filename), calibration);
  for (const [color, count] of Object.entries(counts)) assert.equal(board.counts[color], count, `${name}: ${color}`);
  assert.deepEqual(board.selectedCells, selected, `${name}: selected`);
  checked++;
}
console.log(`minigame vision passed; ${checked} optional real screenshots verified`);
