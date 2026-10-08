'use strict';

const { performance } = require('node:perf_hooks');

function integer(value, name, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${name} must be an integer >= ${minimum}`);
  return value;
}

function normalize(cells) {
  const minX = Math.min(...cells.map(cell => cell[0]));
  const minY = Math.min(...cells.map(cell => cell[1]));
  return cells.map(([x, y]) => [x - minX, y - minY]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

function compare(a, b) {
  return a.requirementsMet - b.requirementsMet || a.targetCells - b.targetCells ||
    a.coveredCells - b.coveredCells || b.operationCost - a.operationCost;
}

/** Bounded anytime search. Required/minCount units take precedence over color and coverage.
 * Shapes are reusable unless maxCount is set; a rotation is one clockwise R press.
 * An impossible requirement returns the best partial layout with requiredSatisfied:false.
 * optimal means the entire lexicographic objective is proven; a timeout keeps the incumbent.
 */
function solve(input) {
  const started = performance.now();
  const width = integer(input.width, 'width', 1);
  const height = integer(input.height, 'height', 1);
  const size = width * height;
  if (size > 256) throw new Error('board must contain at most 256 cells');
  const timeLimitMs = input.timeLimitMs === undefined ? 1000 : Number(input.timeLimitMs);
  if (!Number.isFinite(timeLimitMs) || timeLimitMs < 0) throw new Error('timeLimitMs must be finite and >= 0');
  const deadline = started + timeLimitMs;
  const bits = Array.from({ length: size }, (_, index) => 1n << BigInt(index));
  let blockedMask = 0n;
  for (const cell of input.blocked || []) {
    if (!Array.isArray(cell) || cell.length !== 2) throw new Error('blocked coordinates must be [x,y]');
    const x = integer(cell[0], 'blocked x');
    const y = integer(cell[1], 'blocked y');
    if (x >= width || y >= height) throw new Error('blocked cell is outside the board');
    blockedMask |= bits[y * width + x];
  }
  if (!Array.isArray(input.shapes)) throw new Error('shapes must be an array');
  const shapes = input.shapes.map((value, s) => {
    const shape = Array.isArray(value) ? { cells: value } : value;
    if (!shape || !Array.isArray(shape.cells) || !shape.cells.length) throw new Error(`shape ${s} must have cells`);
    for (const cell of shape.cells) {
      if (!Array.isArray(cell) || cell.length !== 2 || !cell.every(Number.isSafeInteger)) throw new Error(`shape ${s} has invalid coordinates`);
    }
    const cells = normalize(shape.cells);
    if (new Set(cells.map(cell => cell.join(','))).size !== cells.length) throw new Error(`shape ${s} has duplicate cells`);
    const minCount = Math.max(shape.required ? 1 : 0, integer(shape.minCount === undefined ? 0 : shape.minCount, 'minCount'));
    const maxCount = shape.maxCount === undefined ? Infinity : integer(shape.maxCount, 'maxCount');
    if (maxCount < minCount) throw new Error(`shape ${s}: maxCount is smaller than minCount`);
    return { s, id: shape.id === undefined ? String(s) : shape.id, color: shape.color, cells,
      area: cells.length, minCount, maxCount, target: input.targetColor !== undefined && shape.color === input.targetColor };
  });
  if (new Set(shapes.map(shape => shape.id)).size !== shapes.length) throw new Error('shape ids must be unique');
  const requiredUnits = shapes.reduce((sum, shape) => sum + shape.minCount, 0);
  const freeIndices = bits.flatMap((bit, index) => blockedMask & bit ? [] : [index]);
  const availableCells = freeIndices.length;
  const counts = shapes.map(() => 0);
  const byCell = Array.from({ length: size }, () => []);
  let placementCount = 0;
  for (const shape of shapes) {
    if (shape.maxCount === 0) continue;
    const seen = new Set();
    let cells = shape.cells;
    for (let r = 0; r < 4; r++) {
      cells = normalize(cells);
      const key = JSON.stringify(cells);
      if (!seen.has(key)) {
        seen.add(key);
        const maxX = Math.max(...cells.map(cell => cell[0]));
        const maxY = Math.max(...cells.map(cell => cell[1]));
        for (let y = 0; y + maxY < height; y++) for (let x = 0; x + maxX < width; x++) {
          const absolute = cells.map(([dx, dy]) => [x + dx, y + dy]);
          const mask = absolute.reduce((value, [cx, cy]) => value | bits[cy * width + cx], 0n);
          if (mask & blockedMask) continue;
          const placement = { s: shape.s, id: shape.id, color: shape.color, r, x, y, cells: absolute, mask, area: shape.area, target: shape.target, cost: 1 + r };
          for (const [cx, cy] of absolute) byCell[cy * width + cx].push(placement);
          placementCount++;
        }
      }
      cells = cells.map(([x, y]) => [-y, x]);
    }
  }
  // Prefer useful coverage and inexpensive orientations before exploring empty cells.
  for (const candidates of byCell) candidates.sort((a, b) => Number(b.target) - Number(a.target) || b.area - a.area || a.cost - b.cost || a.s - b.s);
  const prepared = performance.now();
  let best = [];
  let bestCounts = [...counts];
  let bestScore = { requirementsMet: 0, requiredUnits, requiredSatisfied: requiredUnits === 0,
    targetCells: 0, coveredCells: 0, emptyCells: availableCells, operationCost: 0, pieceCount: 0, rotations: 0 };
  const path = [];
  const memo = new Map();
  const boundCache = new Map();
  let nodes = 0;
  let timedOut = false;
  let proven = false;
  let memoPrunes = 0;
  let boundPrunes = 0;

  const countKey = () => counts.map((count, s) => shapes[s].maxCount === Infinity ? Math.min(count, shapes[s].minCount) : count).join(',');

  // Area-only bounded knapsack is an admissible upper bound: it ignores geometry,
  // but respects compulsory pieces, quantities and the indivisible areas of shapes.
  function areaBound(remaining) {
    const key = `${remaining}:${countKey()}`;
    if (boundCache.has(key)) return boundCache.get(key);
    function category(target) {
      let dp = Array(remaining + 1).fill(Infinity);
      dp[0] = 0;
      for (const shape of shapes) {
        if (shape.target !== target) continue;
        const need = Math.max(0, shape.minCount - counts[shape.s]);
        const maximum = Math.min(shape.maxCount - counts[shape.s], Math.floor(remaining / shape.area));
        const next = Array(remaining + 1).fill(Infinity);
        for (let used = 0; used <= remaining; used++) {
          if (dp[used] === Infinity) continue;
          for (let count = need; count <= maximum && used + count * shape.area <= remaining; count++) {
            const cells = used + count * shape.area;
            next[cells] = Math.min(next[cells], dp[used] + count);
          }
        }
        dp = next;
      }
      return dp;
    }
    const target = category(true);
    const other = category(false);
    let bound = null;
    for (let t = remaining; t >= 0 && !bound; t--) {
      if (target[t] === Infinity) continue;
      for (let n = remaining - t; n >= 0; n--) {
        if (other[n] === Infinity) continue;
        bound = { target: t, total: t + n, cost: target[t] + other[n] };
        break;
      }
    }
    if (boundCache.size < 50000) boundCache.set(key, bound);
    return bound;
  }
  const rootBound = areaBound(availableCells);

  function search(unavailable, remaining, requirementsMet, targetCells, coveredCells, operationCost, firstIndex) {
    if (proven || timedOut) return;
    nodes++;
    // Checking regularly also covers branches that are immediately pruned.
    if ((nodes === 1 || (nodes & 127) === 0) && performance.now() >= deadline) { timedOut = true; return; }
    const score = { requirementsMet, requiredUnits, requiredSatisfied: requirementsMet === requiredUnits,
      targetCells, coveredCells, emptyCells: availableCells - coveredCells,
      operationCost, pieceCount: path.length, rotations: operationCost - path.length };
    if (compare(score, bestScore) > 0) {
      bestScore = score;
      best = path.slice();
      bestCounts = counts.slice();
      if (rootBound && score.requiredSatisfied && targetCells === rootBound.target && coveredCells === rootBound.total && operationCost === rootBound.cost) {
        proven = true;
        return;
      }
    }
    if (remaining === 0) return;
    if (bestScore.requiredSatisfied) {
      const bound = areaBound(remaining);
      if (!bound || compare({ requirementsMet: requiredUnits, targetCells: targetCells + bound.target,
        coveredCells: coveredCells + bound.total, operationCost: operationCost + bound.cost }, bestScore) <= 0) {
        boundPrunes++;
        return;
      }
    }
    const key = `${unavailable.toString(36)}:${countKey()}`;
    const previous = memo.get(key);
    if (previous && compare(previous, score) >= 0) { memoPrunes++; return; }
    if (memo.size < 200000) memo.set(key, score);
    while (firstIndex < freeIndices.length && unavailable & bits[freeIndices[firstIndex]]) firstIndex++;
    const index = freeIndices[firstIndex];
    const candidates = byCell[index];
    // Required pieces get a first pass only while their minimum is unmet.
    for (let pass = 0; pass < 2; pass++) for (const placement of candidates) {
      const shape = shapes[placement.s];
      const needed = counts[placement.s] < shape.minCount;
      if (needed !== (pass === 0) || counts[placement.s] >= shape.maxCount || unavailable & placement.mask) continue;
      counts[placement.s]++;
      path.push(placement);
      search(unavailable | placement.mask, remaining - placement.area, requirementsMet + Number(needed),
        targetCells + (placement.target ? placement.area : 0), coveredCells + placement.area,
        operationCost + placement.cost, firstIndex + 1);
      path.pop();
      counts[placement.s]--;
      if (proven || timedOut) return;
    }
    // Leaving a cell empty is essential for partial layouts and color-first goals.
    search(unavailable | bits[index], remaining - 1, requirementsMet, targetCells, coveredCells, operationCost, firstIndex + 1);
  }
  search(blockedMask, availableCells, 0, 0, 0, 0, 0);
  const finished = performance.now();
  return {
    best: best.map(({ mask, area, target, cost, ...placement }) => placement),
    score: bestScore,
    counts: Object.fromEntries(shapes.map((shape, s) => [shape.id, bestCounts[s]])),
    optimal: proven || !timedOut,
    timedOut,
    feasible: bestScore.requiredSatisfied,
    timing: { totalMs: finished - started, prepareMs: prepared - started, searchMs: finished - prepared, timeLimitMs },
    stats: { nodes, placements: placementCount, memoPrunes, boundPrunes }
  };
}

module.exports = { solve };
