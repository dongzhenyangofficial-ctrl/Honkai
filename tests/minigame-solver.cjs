'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { solve } = require('../src/minigame-solver.cjs');

function validate(input, result) {
  const used = new Set((input.blocked || []).map(cell => cell.join(',')));
  for (const piece of result.best) for (const [x, y] of piece.cells) {
    assert.ok(x >= 0 && y >= 0 && x < input.width && y < input.height);
    assert.ok(!used.has(`${x},${y}`), 'placements must not overlap blocked or occupied cells');
    used.add(`${x},${y}`);
  }
  assert.equal(result.score.coveredCells, result.best.reduce((sum, piece) => sum + piece.cells.length, 0));
  assert.equal(result.score.operationCost, result.best.reduce((sum, piece) => sum + 1 + piece.r, 0));
}

// Live game trait bars each require two matching pieces, not merely one presence.
const current = { width: 6, height: 5, blocked: [[1, 4]], targetColor: 'orange', shapes: [
  { id: 'O', color: 'orange', required: true, minCount: 2, cells: [[0, 0], [1, 0], [0, 1], [1, 1]] },
  { id: 'L', color: 'orange', cells: [[0, 0], [0, 1], [0, 2], [1, 2]] },
  { id: 'phantom', color: 'gray', required: true, minCount: 2, cells: [[0, 0], [0, 1], [0, 2]] }
] };
const result = solve(current);
validate(current, result);
assert.equal(result.feasible, true);
assert.ok(result.counts.O >= 2);
assert.ok(result.counts.phantom >= 2);
assert.equal(result.score.targetCells, 20);
assert.equal(result.score.coveredCells, 29);
assert.equal(result.score.pieceCount, 8);
assert.equal(result.score.rotations, 1);
assert.equal(result.optimal, true);

// With one-piece minima, color-first search can intentionally leave cells empty.
// This is a synthetic constraint variant, not the requirements of the live game.
const oneRequiredInput = { ...current, shapes: current.shapes.map(shape => ({ ...shape, minCount: shape.required ? 1 : 0 })) };
const oneRequired = solve(oneRequiredInput);
validate(oneRequiredInput, oneRequired);
assert.equal(oneRequired.feasible, true);
assert.equal(oneRequired.score.targetCells, 24);
assert.equal(oneRequired.score.coveredCells, 27);
assert.equal(oneRequired.score.pieceCount, 7);
assert.equal(oneRequired.score.rotations, 0);
assert.equal(oneRequired.optimal, true);

// Legacy shapes are optional, and an impossible-to-place optional piece cannot prevent a solution.
const legacy = { width: 2, height: 1, shapes: [[[0, 0], [1, 0]], [[0, 0], [1, 0], [2, 0]]] };
assert.equal(solve(legacy).score.coveredCells, 2);
const cli = spawnSync(process.execPath, ['scripts/minigame-solve.cjs', JSON.stringify(legacy), '--placements'], { encoding: 'utf8' });
assert.equal(cli.status, 0, cli.stderr);
assert.ok(Array.isArray(JSON.parse(cli.stdout)));

const partialInput = { width: 3, height: 1, shapes: [{ id: 'domino', cells: [[0, 0], [1, 0]], required: true }] };
const partial = solve(partialInput);
validate(partialInput, partial);
assert.equal(partial.score.coveredCells, 2);
assert.equal(partial.feasible, true);
assert.equal(partial.optimal, true);

const limitedInput = { width: 4, height: 1, targetColor: 'orange', shapes: [
  { id: 'orange', color: 'orange', cells: [[0, 0]], maxCount: 2 },
  { id: 'gray', color: 'gray', cells: [[0, 0]], minCount: 2, maxCount: 2 }
] };
const limited = solve(limitedInput);
validate(limitedInput, limited);
assert.deepEqual(limited.counts, { orange: 2, gray: 2 });
assert.equal(limited.score.requiredSatisfied, true);

const unmet = solve({ width: 1, height: 1, targetColor: 'orange', shapes: [
  { id: 'orange', color: 'orange', cells: [[0, 0]] },
  { id: 'gray', color: 'gray', cells: [[0, 0]], minCount: 2 }
] });
assert.equal(unmet.feasible, false);
assert.equal(unmet.score.requirementsMet, 1, 'partial requirement satisfaction precedes target color');
assert.equal(unmet.score.targetCells, 0);

const rotation = solve({ width: 1, height: 2, shapes: [[[0, 0], [1, 0]]] });
assert.equal(rotation.best[0].r, 1);
assert.equal(rotation.score.operationCost, 2);
const cheaper = solve({ width: 2, height: 2, shapes: [[[0, 0]], [[0, 0], [1, 0], [0, 1], [1, 1]]] });
assert.equal(cheaper.score.operationCost, 1);

const timeout = solve({ ...current, timeLimitMs: 0 });
assert.equal(timeout.timedOut, true);
assert.equal(timeout.optimal, false);
assert.ok(Array.isArray(timeout.best));
assert.throws(() => solve({ width: 2, height: 2, shapes: [{ cells: [[0, 0]], minCount: 2, maxCount: 1 }] }), /maxCount/);

// Compare pruning and quantity tracking against a small, unpruned Set-based oracle.
function exhaustive(input) {
  const shapes = input.shapes.map(shape => ({ ...shape, minCount: Math.max(shape.required ? 1 : 0, shape.minCount || 0) }));
  const candidates = [];
  shapes.forEach((shape, s) => {
    let cells = shape.cells;
    const seen = new Set();
    for (let r = 0; r < 4; r++) {
      const left = Math.min(...cells.map(cell => cell[0]));
      const top = Math.min(...cells.map(cell => cell[1]));
      cells = cells.map(([x, y]) => [x - left, y - top]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      const key = JSON.stringify(cells);
      if (!seen.has(key)) {
        seen.add(key);
        for (let y = 0; y < input.height; y++) for (let x = 0; x < input.width; x++) {
          const absolute = cells.map(([cx, cy]) => [cx + x, cy + y]);
          if (absolute.every(([cx, cy]) => cx < input.width && cy < input.height)) candidates.push({ s, r, cells: absolute.map(([cx, cy]) => cy * input.width + cx) });
        }
      }
      cells = cells.map(([x, y]) => [-y, x]);
    }
  });
  let best = [0, 0, 0, 0];
  const counts = shapes.map(() => 0);
  const used = new Set((input.blocked || []).map(([x, y]) => y * input.width + x));
  const better = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  };
  function visit(target, coverage, cost) {
    const score = [shapes.reduce((sum, shape, s) => sum + Math.min(counts[s], shape.minCount), 0), target, coverage, -cost];
    if (better(score, best)) best = score;
    let first = 0;
    while (used.has(first)) first++;
    if (first >= input.width * input.height) return;
    for (const placement of candidates) {
      const shape = shapes[placement.s];
      if (!placement.cells.includes(first) || counts[placement.s] >= (shape.maxCount === undefined ? Infinity : shape.maxCount) || placement.cells.some(cell => used.has(cell))) continue;
      placement.cells.forEach(cell => used.add(cell));
      counts[placement.s]++;
      visit(target + (shape.color === input.targetColor ? placement.cells.length : 0), coverage + placement.cells.length, cost + 1 + placement.r);
      counts[placement.s]--;
      placement.cells.forEach(cell => used.delete(cell));
    }
    used.add(first);
    visit(target, coverage, cost);
    used.delete(first);
  }
  visit(0, 0, 0);
  return best;
}
for (let sample = 0; sample < 32; sample++) {
  const input = { width: 3, height: 2, blocked: sample & 1 ? [[1, 1]] : [], targetColor: 'orange', shapes: [
    { id: 'unit', cells: [[0, 0]], color: sample & 2 ? 'gray' : 'orange', minCount: sample & 4 ? 1 : 0, maxCount: sample & 8 ? 1 : 3 },
    { id: 'domino', cells: [[0, 0], [1, 0]], color: sample & 2 ? 'orange' : 'gray', required: Boolean(sample & 16), maxCount: 2 },
    { id: 'corner', cells: [[0, 0], [0, 1], [1, 1]], color: 'orange', maxCount: 1 }
  ] };
  const actual = solve(input);
  validate(input, actual);
  assert.equal(actual.optimal, true);
  assert.deepEqual([actual.score.requirementsMet, actual.score.targetCells, actual.score.coveredCells, -actual.score.operationCost], exhaustive(input), `oracle mismatch on sample ${sample}`);
}
console.log(JSON.stringify({ ok: true, currentGame: result }, null, 2));
