import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPuzzle, Solver, FILLED } from './solver.ts';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work budget in counted line solves, shared across the set. Puzzles are
// answered in id order (the set is drawn small-first), each taking at most
// its share so one hard puzzle cannot starve the rest.
const TOTAL_BUDGET = 800000;
const ids = readdirSync(I).sort();
let remaining = TOTAL_BUDGET;
for (const id of ids) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const share = Math.floor(remaining / (ids.length - ids.indexOf(id)));
  const solver = new Solver(puzzle, Math.min(share, 300000));
  const grid = solver.solve();
  remaining -= solver.work;
  const rows: string[] = [];
  for (let y = 0; y < puzzle.height; y++) {
    let line = '';
    for (let x = 0; x < puzzle.width; x++) line += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    rows.push(line);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), rows.join('\n') + '\n');
}
