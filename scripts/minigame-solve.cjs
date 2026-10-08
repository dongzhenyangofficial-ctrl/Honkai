// JSON input: {width,height,blocked:[[x,y]],shapes:[{id,cells,color,required}],targetColor}.
// Legacy arrays of cells are accepted; use --placements for the old array-only output.
const fs = require('node:fs');
const { solve } = require('../src/minigame-solver.cjs');

module.exports = { solve };
if (require.main === module) {
  try {
    const argument = process.argv.slice(2).find(value => value !== '--placements');
    const result = solve(JSON.parse(argument || fs.readFileSync(0, 'utf8')));
    console.log(JSON.stringify(process.argv.includes('--placements') ? result.best : result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
