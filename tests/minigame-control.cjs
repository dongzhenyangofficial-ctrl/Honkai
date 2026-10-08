'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {analyze, decodePNG, encodePNG} = require('../src/minigame-vision.cjs');
const {handle, rotated} = require('../src/minigame-control.cjs');

const size = {width: 640, height: 480};
const grid = {cols: 4, rows: 3, x0: 100, y0: 100, dx: 80, dy: 80};
const palette = {empty: [43, 50, 56], blocked: [81, 84, 105], orange: [252, 188, 155], yellow: [255, 230, 152], gray: [180, 165, 172], selectedInvalid: [240, 155, 149], unknown: [45, 140, 80]};
const coord = ([x, y]) => ({x: grid.x0 + x * grid.dx, y: grid.y0 + y * grid.dy});

function frame(occupied = [], selected = []) {
  const image = {width: size.width, height: size.height, data: Buffer.alloc(size.width * size.height * 4)};
  function rect(x0, y0, x1, y1, color) {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) image.data.set([...color, 255], (y * image.width + x) * 4);
  }
  rect(0, 0, image.width - 1, image.height - 1, [35, 45, 55]);
  const cells = Array.from({length: grid.rows}, () => Array(grid.cols).fill('empty'));
  for (const [x, y, color] of occupied) cells[y][x] = color;
  for (let y = 0; y < grid.rows; y++) for (let x = 0; x < grid.cols; x++) {
    const p = coord([x, y]);
    rect(p.x - 34, p.y - 34, p.x + 34, p.y + 34, palette[cells[y][x]]);
  }
  for (const [x, y] of selected) {
    const p = coord([x, y]);
    rect(p.x - 41, p.y - 41, p.x + 41, p.y + 41, [54, 245, 205]);
    rect(p.x - 37, p.y - 37, p.x + 37, p.y + 37, [254, 252, 230]);
    rect(p.x - 34, p.y - 34, p.x + 34, p.y + 34, palette[cells[y][x]]);
  }
  return encodePNG(image);
}

function mock(frames = [frame()], sizes = []) {
  const events = []; let screenshots = 0, evaluations = 0;
  const page = {
    async evaluate() { const result = sizes[Math.min(evaluations++, sizes.length - 1)] || size; return {...result}; },
    async screenshot(options) { events.push({type: 'screenshot', options}); return frames[Math.min(screenshots++, frames.length - 1)]; },
    mouse: {
      async move(x, y, options) { events.push({type: 'move', x, y, options}); },
      async down() { events.push({type: 'down'}); },
      async up() { events.push({type: 'up'}); },
      async click(x, y, options) { events.push({type: 'click', x, y, options}); },
    },
    keyboard: {
      async down(key) { events.push({type: 'keyDown', key}); },
      async up(key) { events.push({type: 'keyUp', key}); },
    },
  };
  return {adapter: {page}, events, actions: () => events.filter(event => event.type !== 'screenshot'), setSizes(next) { sizes = next; evaluations = 0; }};
}
// Seed the matching region for cache-recovery fixtures; boundary isolation is
// checked separately from the recovery behavior.
function seedRegion(adapter, step) {
  const entry=Object.entries(adapter.minigameCalibration)[0];
  const key=JSON.parse(entry[0]);
  const targets=rotated(step.cells,step.rotate||0).map(([x,y])=>[x+step.at[0],y+step.at[1]]);
  key.edge=[step.at[0]===0,step.at[1]===0,Math.max(...targets.map(c=>c[0]))===grid.cols-1,Math.max(...targets.map(c=>c[1]))===grid.rows-1];
  adapter.minigameCalibration={[JSON.stringify(key)]:entry[1]};
}
const basePlace = {type: 'place', id: 'test-L', color: 'orange', from: {x: 570, y: 100}, cells: [[0, 0], [0, 1], [1, 1]], at: [1, 0], rotate: 1};
const finalCells = rotated(basePlace.cells, 1).map(([x, y]) => [x + 1, y]);
const colored = (cells, color = 'orange') => cells.map(([x, y]) => [x, y, color]);
const settled = frame(colored(finalCells));
const selected = frame(colored(finalCells), finalCells);
const tests = [];
function test(name, body) { tests.push({name, body}); }

test('all actions are preflighted before the first mouse action', async () => {
  const m = mock();
  await assert.rejects(handle(m.adapter, {steps: [{type: 'click', x: 50, y: 50}, {type: 'drag', from: {x: 100, y: 100}, to: {x: 900, y: 100}}]}), /INVALID_POINT/);
  assert.equal(m.actions().length, 0);
});

test('unsupported placement colors are rejected before mouse actions', async () => {
  const m = mock([frame(), selected, settled]);
  await assert.rejects(handle(m.adapter, {grid, steps: [{...basePlace, color: 'green'}]}), /INVALID_PLACEMENT/);
  assert.equal(m.actions().length, 0);
});

test('duplicate shape cells are rejected before any action in the batch', async () => {
  const m = mock();
  await assert.rejects(handle(m.adapter, {grid, steps: [{type: 'click', x: 50, y: 50}, {...basePlace, cells: [[0, 0], [0, 0]]}]}), /INVALID_PLACEMENT/);
  assert.equal(m.actions().length, 0);
});

test('an expected viewport mismatch causes no mouse action', async () => {
  const m = mock();
  await assert.rejects(handle(m.adapter, {expectedSize: {width: 641, height: 480}, steps: [{type: 'click', x: 50, y: 50}]}), /VIEWPORT_CHANGED/);
  assert.equal(m.actions().length, 0);
});

test('a viewport change during baseline capture causes no mouse action', async () => {
  const m = mock([frame()], [size, size, {...size, width: 641}]);
  await assert.rejects(handle(m.adapter, {grid, steps: [basePlace]}), /VIEWPORT_CHANGED/);
  assert.equal(m.actions().length, 0);
});

test('an unknown cell outside the placement also prevents all mouse actions', async () => {
  const unknown = [3, 2, 'unknown'];
  const m = mock([frame([unknown]), frame([...colored(finalCells), unknown], finalCells), frame([...colored(finalCells), unknown])]);
  const result = await handle(m.adapter, {grid, steps: [basePlace]});
  assert.equal(result.ok, false);
  assert.equal(m.actions().length, 0);
});

test('a black transition frame cannot be treated as an empty playable board', async () => {
  const image = {width: size.width, height: size.height, data: Buffer.alloc(size.width * size.height * 4)};
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
  const m = mock([encodePNG(image), selected, settled]);
  const result = await handle(m.adapter, {grid, steps: [basePlace]});
  assert.equal(result.ok, false);
  assert.equal(m.actions().length, 0);
});

test('an existing selected piece prevents taking another chip', async () => {
  const m = mock([frame([[3, 2, 'yellow']], [[3, 2]]), selected, settled]);
  const result = await handle(m.adapter, {grid, steps: [basePlace]});
  assert.equal(result.ok, false);
  assert.equal(m.actions().length, 0);
});

test('a wrong placement color stops the batch before subsequent clicks', async () => {
  const m = mock([frame(), frame(colored(finalCells, 'yellow'), finalCells), frame(colored(finalCells, 'yellow'))]);
  const result = await handle(m.adapter, {grid, steps: [basePlace, {type: 'click', x: 12, y: 13}]});
  assert.equal(result.ok, false);
  assert.equal(result.error, 'PLACEMENT_VERIFICATION_FAILED');
  assert.equal(result.completed, 0);
  assert.equal(m.events.some(event => event.type === 'click' && event.x === 12 && event.y === 13), false);
});

test('unexpected changes outside the target stop the batch', async () => {
  const m = mock([frame(), selected, frame([...colored(finalCells), [3, 2, 'gray']])]);
  const result = await handle(m.adapter, {grid, steps: [basePlace, {type: 'click', x: 12, y: 13}]});
  assert.equal(result.ok, false);
  assert.equal(result.error, 'UNEXPECTED_BOARD_CHANGE');
  assert.equal(m.events.some(event => event.type === 'click' && event.x === 12 && event.y === 13), false);
});

test('rotation translation is measured and corrected before successful verification', async () => {
  const displaced = rotated(basePlace.cells, 1).map(([x, y]) => [x, y + 1]);
  const initialSelected = frame(colored(displaced), displaced);
  assert.deepEqual(analyze(initialSelected, grid).selectedCells, [[0, 1], [1, 1], [0, 2]]);
  const m = mock([frame(), initialSelected, settled]);
  const result = await handle(m.adapter, {grid, steps: [basePlace]});
  assert.equal(result.ok, true, result.error);
  assert.equal(result.completed, 1);
  assert.equal(result.metrics.corrections, 1);
  assert.equal(result.metrics.captures.length, 3, 'baseline, selected position, and final board');
  assert.equal(result.metrics.actions[0].verified, true);
  assert.deepEqual(result.metrics.actions[0].calibratedOffset, [-1, 1]);
  assert.equal(m.events.filter(event => event.type === 'down').length, 2);
  assert.equal(m.events.filter(event => event.type === 'keyDown' && event.key === 'r').length, 1);
  const moves = m.events.filter(event => event.type === 'move');
  assert.deepEqual({x: moves[2].x, y: moves[2].y}, coord([0, 1]));
  assert.deepEqual({x: moves[3].x, y: moves[3].y}, coord([1, 0]));
});

test('a verified calibration reuses the offset with one final placement capture', async () => {
  const first = {...basePlace, rotate: 0, at: [0, 0]};
  const second = {...first, at: [2, 0]};
  const firstCells = first.cells, secondCells = first.cells.map(([x, y]) => [x + 2, y]);
  const firstSettled = frame(colored(firstCells));
  const m = mock([frame(), frame(colored(firstCells), firstCells), firstSettled, firstSettled, frame(colored([...firstCells, ...secondCells]))]);
  const initial = await handle(m.adapter, {grid, steps: [first]});
  assert.equal(initial.ok, true, initial.error);
  seedRegion(m.adapter, second);
  const reused = await handle(m.adapter, {grid, steps: [second]});
  assert.equal(reused.ok, true, reused.error);
  assert.equal(reused.metrics.actions[0].calibrationReused, true);
  assert.equal(reused.metrics.captures.length, 2, 'one baseline and one final capture');
  assert.equal(reused.metrics.corrections, 0);
  assert.equal(m.events.filter(event => event.type === 'down').length, 2);
});

test('edge calibration is not reused in a different board region', async () => {
  const first={...basePlace,rotate:0,at:[0,0]},second={...first,at:[2,0]};
  const a=first.cells,b=first.cells.map(([x,y])=>[x+2,y]);
  const settledA=frame(colored(a)),settledB=frame(colored([...a,...b]));
  const m=mock([frame(),frame(colored(a),a),settledA,settledA,frame(colored([...a,...b]),b),settledB]);
  assert.equal((await handle(m.adapter,{grid,steps:[first]})).ok,true);
  const result=await handle(m.adapter,{grid,steps:[second]});
  assert.equal(result.ok,true,result.error);
  assert.equal(result.metrics.actions[0].calibrationReused,undefined);
  assert.equal(result.metrics.captures.length,3);
});

test('a calibration hit still verifies the board and stops a failed batch', async () => {
  const first = {...basePlace, rotate: 0, at: [0, 0]};
  const second = {...first, at: [2, 0]};
  const firstCells = first.cells, secondCells = first.cells.map(([x, y]) => [x + 2, y]);
  const firstSettled = frame(colored(firstCells));
  const wrongFinal = frame([...colored(firstCells), ...colored(secondCells, 'yellow')]);
  const m = mock([frame(), frame(colored(firstCells), firstCells), firstSettled, firstSettled, wrongFinal]);
  assert.equal((await handle(m.adapter, {grid, steps: [first]})).ok, true);
  seedRegion(m.adapter, second);
  const result = await handle(m.adapter, {grid, steps: [second, {type: 'click', x: 12, y: 13}]});
  assert.equal(result.ok, false);
  assert.equal(result.error, 'PLACEMENT_VERIFICATION_FAILED');
  assert.equal(result.completed, 0);
  assert.equal(m.events.some(event => event.type === 'click' && event.x === 12 && event.y === 13), false);
  assert.deepEqual(m.adapter.minigameCalibration, {}, 'a failed cached placement invalidates its offset');
});

test('a transient placement animation is rechecked without repeating the drag', async () => {
  const transient = frame(finalCells.map(([x, y], i) => [x, y, i === 0 ? 'unknown' : 'orange']));
  const m = mock([frame(), selected, transient, settled]);
  const result = await handle(m.adapter, {grid, steps: [basePlace]});
  assert.equal(result.ok, true, result.error);
  assert.equal(result.completed, 1);
  assert.equal(result.metrics.captures.length, 4);
  assert.equal(result.metrics.corrections, 0);
  assert.equal(m.events.filter(event => event.type === 'down').length, 1);
});

test('a cached edge displacement is recovered from newly colored cells', async () => {
  const first = {...basePlace, id: 'gray-I2', color: 'gray', cells: [[0, 0], [0, 1]], rotate: 0, at: [0, 0]};
  const second = {...first, at: [2, 1]};
  const firstCells = [[0, 0], [0, 1]], shiftedCells = [[2, 0], [2, 1]], targetCells = [[2, 1], [2, 2]];
  const firstSettled = frame(colored(firstCells, 'gray'));
  const wrong = frame(colored([...firstCells, ...shiftedCells], 'gray'));
  const m = mock([frame(), frame(colored(firstCells, 'gray'), firstCells), firstSettled, firstSettled, wrong, wrong, frame(colored([...firstCells, ...targetCells], 'gray'))]);
  assert.equal((await handle(m.adapter, {grid, steps: [first]})).ok, true);
  seedRegion(m.adapter, second);
  const result = await handle(m.adapter, {grid, steps: [second]});
  assert.equal(result.ok, true, result.error);
  assert.equal(result.metrics.corrections, 1);
  assert.equal(result.metrics.captures.length, 4);
  assert.deepEqual(result.metrics.actions[0].calibratedOffset, [0, -1]);
  const moves = m.events.filter(event => event.type === 'move');
  assert.deepEqual({x: moves.at(-2).x, y: moves.at(-2).y}, coord([2, 0]));
  assert.deepEqual({x: moves.at(-1).x, y: moves.at(-1).y}, coord([2, 1]));
});

test('a cached invalid placement can be corrected using its retained selection', async () => {
  const first = {...basePlace, id: 'gray-I2', color: 'gray', cells: [[0, 0], [0, 1]], rotate: 0, at: [0, 0]};
  const second = {...first, at: [2, 1]}, blocked = [2, 0, 'blocked'];
  const firstCells = [[0, 0], [0, 1]], shiftedCells = [[2, 0], [2, 1]], targetCells = [[2, 1], [2, 2]];
  const firstSettled = frame([...colored(firstCells, 'gray'), blocked]);
  const invalid = frame([...colored(firstCells, 'gray'), [2, 0, 'selectedInvalid'], [2, 1, 'gray']], shiftedCells);
  const m = mock([frame([blocked]), frame([...colored(firstCells, 'gray'), blocked], firstCells), firstSettled, firstSettled, invalid, invalid, frame([...colored([...firstCells, ...targetCells], 'gray'), blocked])]);
  assert.equal((await handle(m.adapter, {grid, steps: [first]})).ok, true);
  seedRegion(m.adapter, second);
  const result = await handle(m.adapter, {grid, steps: [second]});
  assert.equal(result.ok, true, result.error);
  assert.equal(result.metrics.corrections, 1);
  assert.equal(result.board.cells[0][2], 'blocked');
  assert.deepEqual(result.board.selectedCells, []);
});

test('a viewport failure while rechecking a cache hit never causes a corrective drag', async () => {
  const first = {...basePlace, id: 'gray-I2', color: 'gray', cells: [[0, 0], [0, 1]], rotate: 0, at: [0, 0]};
  const second = {...first, at: [2, 1]};
  const firstCells = [[0, 0], [0, 1]], shiftedCells = [[2, 0], [2, 1]];
  const firstSettled = frame(colored(firstCells, 'gray'));
  const shiftedSelected = frame(colored([...firstCells, ...shiftedCells], 'gray'), shiftedCells);
  const m = mock([frame(), frame(colored(firstCells, 'gray'), firstCells), firstSettled, firstSettled, shiftedSelected]);
  assert.equal((await handle(m.adapter, {grid, steps: [first]})).ok, true);
  seedRegion(m.adapter, second);
  m.events.length = 0;
  m.setSizes([size, size, size, size, size, {...size, width: 641}]);
  await assert.rejects(handle(m.adapter, {grid, steps: [second]}), /VIEWPORT_CHANGED/);
  assert.equal(m.events.filter(event => event.type === 'down').length, 1, 'only the initial source drag may occur');
  assert.equal(m.events.filter(event => event.type === 'click').length, 1, 'only the initial deselection may occur');
});

test('a residual one-cell shift after correction gets one verified recovery', async () => {
  const wrongCells=finalCells.map(([x,y])=>[x-1,y]);
  const wrong=frame(colored(wrongCells));
  const m=mock([frame(),frame(colored(wrongCells),wrongCells),wrong,wrong,settled]);
  const result=await handle(m.adapter,{grid,steps:[basePlace]});
  assert.equal(result.ok,true,result.error);
  assert.equal(result.metrics.corrections,2);
  assert.equal(m.events.filter(e=>e.type==='down').length,3);
});

test('device-pixel screenshots are normalized to the CSS grid', async () => {
  const source = decodePNG(settled);
  const large = {width: size.width * 2, height: size.height * 2, data: Buffer.alloc(size.width * size.height * 16)};
  for (let y = 0; y < large.height; y++) for (let x = 0; x < large.width; x++) {
    const a = (Math.floor(y / 2) * size.width + Math.floor(x / 2)) * 4;
    source.data.copy(large.data, (y * large.width + x) * 4, a, a + 4);
  }
  const m = mock([encodePNG(large)]);
  const result = await handle(m.adapter, {grid, steps: []});
  assert.equal(result.ok, true);
  assert.equal(result.board.width, size.width);
  assert.equal(result.board.height, size.height);
  assert.equal(result.board.counts.orange, 3);
  assert.equal(m.events[0].options.scale, 'device');
});

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'honkai-minigame-test-'));
  const oldHome = process.env.HONKAI_HOME;
  process.env.HONKAI_HOME = root;
  delete require.cache[require.resolve('../src/data-root.cjs')];
  const realTimeout = global.setTimeout;
  global.setTimeout = callback => { queueMicrotask(callback); return 0; };
  let failed = 0;
  try {
    for (const {name, body} of tests) {
      try { await body(); console.log(`PASS ${name}`); }
      catch (error) { failed++; console.error(`FAIL ${name}: ${error.stack}`); }
    }
  } finally {
    global.setTimeout = realTimeout;
    if (oldHome === undefined) delete process.env.HONKAI_HOME; else process.env.HONKAI_HOME = oldHome;
    delete require.cache[require.resolve('../src/data-root.cjs')];
    await fs.rm(root, {recursive: true, force: true});
  }
  if (failed) process.exitCode = 1;
  else console.log(`minigame control passed; ${tests.length} mocked browser regressions verified`);
})().catch(error => { console.error(error); process.exitCode = 1; });
