// Nonogram solver: exact line solving (forward/backward DP over block
// placements) to a fixed point, then depth-first search. At each node the
// unknown cells of the most constrained line are probed (both values tried
// with line solving): a contradicting value is a deduction, otherwise the
// cell whose trial constrains the most is the branch. Deterministic: the
// search is budgeted by counted line solves, never by the wall clock, so
// two runs write identical bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

type Status = 'solved' | 'stuck' | 'contradiction' | 'out';

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

function readPuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width: width!,
    height: height!,
    rows: lines.slice(1, 1 + height!).map(clue),
    cols: lines.slice(1 + height!, 1 + height! + width!).map(clue),
  };
}

// Scratch space, sized to the longest line / most blocks, reused by every
// line solve so nothing is allocated in the hot loop.
class LineScratch {
  emp: Int32Array;
  fil: Int32Array;
  fwd: Uint8Array;
  bwd: Uint8Array;
  canEmpty: Uint8Array;
  fillMark: Int32Array;
  constructor(L: number, K: number) {
    this.emp = new Int32Array(L + 1);
    this.fil = new Int32Array(L + 1);
    this.fwd = new Uint8Array((K + 1) * (L + 1));
    this.bwd = new Uint8Array((K + 1) * (L + 2));
    this.canEmpty = new Uint8Array(L);
    this.fillMark = new Int32Array(L + 1);
  }
}

// Forward/backward feasibility tables for one line against its clue.
// fwd[j][i]: blocks 0..j-1 fit in [0,i). bwd[j][i]: blocks j..k-1 fit in
// [i,L). Returns false when no placement fits (a contradiction).
function computeTables(line: Int8Array, clue: number[], s: LineScratch): boolean {
  const L = line.length;
  const k = clue.length;
  const { emp, fil, fwd, bwd } = s;
  fwd.fill(0);
  bwd.fill(0);
  for (let i = 0; i < L; i++) {
    emp[i + 1] = emp[i] + (line[i] === EMPTY ? 1 : 0);
    fil[i + 1] = fil[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmp = (a: number, b: number): boolean => emp[b] - emp[a] === 0;
  const noFil = (a: number, b: number): boolean => fil[b] - fil[a] === 0;
  const W1 = L + 1;
  for (let i = 0; i <= L; i++) fwd[i] = noFil(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[j * W1 + i - 1] === 1 && line[i - 1] !== FILLED;
      const st = i - len;
      if (!ok && st >= 0 && noEmp(st, i)) {
        ok = j === 1 ? fwd[st] === 1 : st >= 1 && line[st - 1] !== FILLED && fwd[(j - 1) * W1 + st - 1] === 1;
      }
      fwd[j * W1 + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  const W2 = L + 2;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFil(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[j * W2 + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmp(i, e)) {
        ok = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      }
      bwd[j * W2 + i] = ok ? 1 : 0;
    }
  }
  return true;
}

// Solve one line exactly: `out` gets every cell all consistent placements
// agree on (FILLED / EMPTY / UNKNOWN). Returns false on contradiction.
function solveLine(line: Int8Array, clue: number[], out: Int8Array, s: LineScratch): boolean {
  const L = line.length;
  const k = clue.length;
  if (!computeTables(line, clue, s)) return false;
  const { emp, fwd, bwd, canEmpty, fillMark } = s;
  const W1 = L + 1;
  const W2 = L + 2;
  canEmpty.fill(0);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  fillMark.fill(0);
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let st = 0; st + len <= L; st++) {
      if (emp[st + len] - emp[st] !== 0) continue;
      const left = j === 0 ? fwd[st] === 1 : st >= 1 && line[st - 1] !== FILLED && fwd[j * W1 + st - 1] === 1;
      if (!left) continue;
      const e = st + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[st]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

class Solver {
  p: Puzzle;
  work = 0;
  budget: number;
  scratch: LineScratch;
  rowBuf: Int8Array;
  rowOut: Int8Array;
  colBuf: Int8Array;
  colOut: Int8Array;
  rowDirty: Uint8Array;
  colDirty: Uint8Array;

  constructor(p: Puzzle, budget: number) {
    this.p = p;
    this.budget = budget;
    const L = Math.max(p.width, p.height);
    let K = 0;
    for (const c of [...p.rows, ...p.cols]) K = Math.max(K, c.length);
    this.scratch = new LineScratch(L, K);
    this.rowBuf = new Int8Array(p.width);
    this.rowOut = new Int8Array(p.width);
    this.colBuf = new Int8Array(p.height);
    this.colOut = new Int8Array(p.height);
    this.rowDirty = new Uint8Array(p.height);
    this.colDirty = new Uint8Array(p.width);
  }

  // Line solving to a fixed point on `grid` (changed in place). With dirty
  // sets, only those lines start dirty (cascades mark more); without them,
  // every line starts dirty.
  lineSolve(grid: Int8Array, dirtyRows: Uint8Array | null = null, dirtyCols: Uint8Array | null = null): Status {
    const { width: W, height: H, rows, cols } = this.p;
    const rowDirty = dirtyRows ?? this.rowDirty.fill(1);
    const colDirty = dirtyCols ?? this.colDirty.fill(1);
    for (let more = true; more; ) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          this.rowBuf[x] = grid[y * W + x]!;
          if (this.rowBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.work > this.budget) return 'out';
        if (!solveLine(this.rowBuf, rows[y]!, this.rowOut, this.scratch)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (this.rowOut[x] !== this.rowBuf[x]) {
            grid[y * W + x] = this.rowOut[x]!;
            colDirty[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          this.colBuf[y] = grid[y * W + x]!;
          if (this.colBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.work > this.budget) return 'out';
        if (!solveLine(this.colBuf, cols[x]!, this.colOut, this.scratch)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (this.colOut[y] !== this.colBuf[y]) {
            grid[y * W + x] = this.colOut[y]!;
            rowDirty[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return this.verify(grid) ? 'solved' : 'contradiction';
  }

  verify(grid: Int8Array): boolean {
    const { width: W, height: H, rows, cols } = this.p;
    const clueOf = (cells: Int8Array): number[] => {
      const out: number[] = [];
      let run = 0;
      for (const c of cells) {
        if (c === FILLED) run++;
        else if (run > 0) {
          out.push(run);
          run = 0;
        }
      }
      if (run > 0) out.push(run);
      return out;
    };
    const same = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
    for (let y = 0; y < H; y++) if (!same(clueOf(grid.subarray(y * W, (y + 1) * W)), rows[y]!)) return false;
    for (let x = 0; x < W; x++) {
      const col = new Int8Array(H);
      for (let y = 0; y < H; y++) col[y] = grid[y * W + x]!;
      if (!same(clueOf(col), cols[x]!)) return false;
    }
    return true;
  }

  // One trial: set one cell, line-solve from its row and column only.
  // Returns the trial grid and its status, plus how many cells it set.
  trial(grid: Int8Array, cell: number, value: number): { grid: Int8Array; status: Status; set: number } {
    const g = grid.slice();
    g[cell] = value;
    const { width: W, height: H } = this.p;
    const dr = new Uint8Array(H);
    const dc = new Uint8Array(W);
    dr[(cell / W) | 0] = 1;
    dc[cell % W] = 1;
    const status = this.lineSolve(g, dr, dc);
    let set = 0;
    for (let i = 0; i < g.length; i++) if (g[i] !== UNKNOWN && grid[i] === UNKNOWN) set++;
    return { grid: g, status, set };
  }

  // The row or column with the fewest unknown cells: {isRow, index, cells}.
  // `cells` holds the unknown cell indices (grid offsets), at most `max`.
  mostConstrained(grid: Int8Array, max: number): { isRow: boolean; index: number; cells: number[] } {
    const { width: W, height: H } = this.p;
    let bestIsRow = true;
    let bestIndex = 0;
    let bestCells: number[] = [];
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && n < bestCount) {
        bestCount = n;
        bestIsRow = true;
        bestIndex = y;
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && n < bestCount) {
        bestCount = n;
        bestIsRow = false;
        bestIndex = x;
      }
    }
    if (bestIsRow) {
      for (let x = 0; x < W && bestCells.length < max; x++) {
        if (grid[bestIndex * W + x] === UNKNOWN) bestCells.push(bestIndex * W + x);
      }
    } else {
      for (let y = 0; y < H && bestCells.length < max; y++) {
        if (grid[y * W + bestIndex] === UNKNOWN) bestCells.push(y * W + bestIndex);
      }
    }
    return { isRow: bestIsRow, index: bestIndex, cells: bestCells };
  }

  // Full probe (kit-style): every unknown cell tried both ways, in scan
  // order, repeating passes until nothing moves. A value that contradicts
  // is ruled out; cells both trials agree on are set. This is what
  // collapses the medium puzzles; it is run only at the root.
  fullProbe(grid: Int8Array): Status {
    let r = this.lineSolve(grid);
    if (r !== 'stuck') return r;
    for (let moved = true; moved; ) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        const a = this.trial(grid, cell, FILLED);
        if (a.status === 'out') return 'out';
        if (a.status === 'solved') {
          grid.set(a.grid);
          return 'solved';
        }
        const b = this.trial(grid, cell, EMPTY);
        if (b.status === 'out') return 'out';
        if (b.status === 'solved' && a.status === 'contradiction') {
          grid.set(b.grid);
          return 'solved';
        }
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        let changed = false;
        if (a.status === 'contradiction') {
          grid.set(b.grid);
          changed = true;
        } else if (b.status === 'contradiction') {
          grid.set(a.grid);
          changed = true;
        } else {
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i]!;
              changed = true;
            }
          }
          if (changed) {
            r = this.lineSolve(grid);
            if (r !== 'stuck') return r;
          }
        }
        if (changed) moved = true;
      }
    }
    return 'stuck';
  }

  // Probe the most constrained line's unknown cells: a trial that
  // contradicts forces the other value (deduction, adopt that trial grid);
  // otherwise remember the cell whose trial constrains the most, for the
  // branch. Returns 'solved' | 'contradiction' | 'out' | 'stuck', and, when
  // stuck, the branch cell and the value to try first.
  probe(grid: Int8Array): { status: Status; cell: number; value: number } {
    for (let round = 0; round < 12; round++) {
      const { cells } = this.mostConstrained(grid, 24);
      if (cells.length === 0) return { status: this.verify(grid) ? 'solved' : 'contradiction', cell: -1, value: FILLED };
      let bestCell = -1;
      let bestValue = FILLED;
      let bestSet = -1;
      let deduced = false;
      for (const cell of cells) {
        const a = this.trial(grid, cell, FILLED);
        if (a.status === 'out') return { status: 'out', cell: -1, value: FILLED };
        if (a.status === 'solved') {
          grid.set(a.grid);
          return { status: 'solved', cell: -1, value: FILLED };
        }
        const b = this.trial(grid, cell, EMPTY);
        if (b.status === 'out') return { status: 'out', cell: -1, value: FILLED };
        if (b.status === 'solved' && a.status === 'contradiction') {
          grid.set(b.grid);
          return { status: 'solved', cell: -1, value: FILLED };
        }
        if (a.status === 'contradiction' && b.status === 'contradiction') return { status: 'contradiction', cell: -1, value: FILLED };
        if (a.status === 'contradiction') {
          grid.set(b.grid);
          deduced = true;
          break;
        }
        if (b.status === 'contradiction') {
          grid.set(a.grid);
          deduced = true;
          break;
        }
        const set = Math.max(a.set, b.set);
        if (set > bestSet) {
          bestSet = set;
          bestCell = cell;
          bestValue = a.set >= b.set ? FILLED : EMPTY;
        }
      }
      if (deduced) {
        const r = this.lineSolve(grid);
        if (r !== 'stuck') return { status: r, cell: -1, value: FILLED };
        continue;
      }
      return { status: 'stuck', cell: bestCell, value: bestValue };
    }
    return { status: 'stuck', cell: this.mostConstrained(grid, 1).cells[0] ?? -1, value: FILLED };
  }

  search(grid: Int8Array, depth: number): { status: Status; grid: Int8Array | null } {
    const status = depth === 0 ? this.fullProbe(grid) : this.lineSolve(grid);
    if (status === 'solved') return { status, grid };
    if (status !== 'stuck') return { status, grid: null };
    const pr = this.probe(grid);
    if (pr.status === 'solved') return { status: 'solved', grid };
    if (pr.status !== 'stuck') return { status: pr.status, grid: null };
    const cell = pr.cell;
    if (cell < 0) return { status: 'contradiction', grid: null };
    const first = pr.value;
    const second = first === FILLED ? EMPTY : FILLED;
    for (const v of [first, second]) {
      const g = grid.slice();
      g[cell] = v;
      const r = this.search(g, depth + 1);
      if (r.status === 'solved') return r;
      if (r.status === 'out') return r;
    }
    return { status: 'contradiction', grid: null };
  }

  solve(): Int8Array {
    const grid = new Int8Array(this.p.width * this.p.height);
    const r = this.search(grid, 0);
    if (r.status === 'solved' && r.grid) return r.grid;
    return grid; // partial grid: unknowns stay empty, a valid 0-point answer
  }
}

export { readPuzzle, Solver, FILLED };
