// Rubik's Cube solver for make.fun rubiks-cube-solver-01.
// Original implementation of Herbert Kociemba's two-phase algorithm:
//   phase 1 drives corner twist, edge flip and the UD-slice combination to the
//   subgroup G1 = <U,D,R2,F2,L2,B2>; phase 2 then solves inside G1.
// All move and pruning tables are generated at startup from the cubie move
// definitions below. The search enumerates phase-1 solutions of increasing
// length and solves phase 2 optimally for each, keeping the shortest total
// found within a fixed node budget. The budget counts search nodes, never the
// clock, so two runs on the same input produce byte-identical output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Deterministic work budget: search nodes allowed per cube (both phases,
// both the cube and its inverse share this budget).
const NODE_BUDGET = 40000000;

// Faces are numbered U R F D L B. A move is face*3 + power, where power
// 0 = quarter turn clockwise, 1 = half turn, 2 = quarter turn anticlockwise.
// Corners: URF UFL ULB UBR DFR DLF DBL DRB.
// Edges:   UR UF UL UB DR DF DL DB FR FL BL BR.
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose cubie state `a` with move/state `b` (apply a, then b).
function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const s = b.cp[i]; cp[i] = a.cp[s]; co[i] = (a.co[s] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const s = b.ep[i]; ep[i] = a.ep[s]; eo[i] = (a.eo[s] + b.eo[i]) & 1; }
  return { cp, co, ep, eo };
}
const IDENTITY = { cp: [0,1,2,3,4,5,6,7], co: [0,0,0,0,0,0,0,0],
                   ep: [0,1,2,3,4,5,6,7,8,9,10,11], eo: [0,0,0,0,0,0,0,0,0,0,0,0] };
// The 18 moves as cubie states.
const MOVES = [];
for (let face = 0; face < 6; face++) {
  let s = IDENTITY;
  for (let power = 0; power < 3; power++) { s = compose(s, QUARTER[face]); MOVES.push(s); }
}
// Phase-2 moves: U U2 U' D D2 D' R2 F2 L2 B2 (indices into MOVES).
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

// ---------- facelet parsing ----------
// Facelet slots of each corner/edge position in the 54-letter string
// (faces U R F D L B, nine each), primary (U/D, resp. F/B) slot first.
const F9 = (face, n) => 9 * face + n - 1; // face index, 1-based slot
const CORNER_SLOTS = [
  [F9(0,9), F9(1,1), F9(2,3)], [F9(0,7), F9(2,1), F9(4,3)],
  [F9(0,1), F9(4,1), F9(5,3)], [F9(0,3), F9(5,1), F9(1,3)],
  [F9(3,3), F9(2,9), F9(1,7)], [F9(3,1), F9(4,9), F9(2,7)],
  [F9(3,7), F9(5,9), F9(4,7)], [F9(3,9), F9(1,9), F9(5,7)],
];
const EDGE_SLOTS = [
  [F9(0,6), F9(1,2)], [F9(0,8), F9(2,2)], [F9(0,4), F9(4,2)], [F9(0,2), F9(5,2)],
  [F9(3,6), F9(1,8)], [F9(3,2), F9(2,8)], [F9(3,4), F9(4,8)], [F9(3,8), F9(5,8)],
  [F9(2,6), F9(1,4)], [F9(2,4), F9(4,6)], [F9(5,6), F9(4,4)], [F9(5,4), F9(1,6)],
];
const CORNER_NAMES = ['URF','UFL','ULB','UBR','DFR','DLF','DBL','DRB'];
const EDGE_NAMES = ['UR','UF','UL','UB','DR','DF','DL','DB','FR','FL','BL','BR'];

function parseCube(text) {
  const s = text.trim();
  if (s.length !== 54) throw new Error('cube.txt is not 54 letters');
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_SLOTS[i].map((p) => s[p]);
    const j = CORNER_NAMES.findIndex((name) =>
      [...name].sort().join('') === [...cols].sort().join(''));
    if (j < 0) throw new Error('bad corner in cube.txt');
    cp[i] = j;
    co[i] = cols.indexOf(CORNER_NAMES[j][0]); // slot holding the U/D colour
  }
  for (let i = 0; i < 12; i++) {
    const cols = EDGE_SLOTS[i].map((p) => s[p]);
    const j = EDGE_NAMES.findIndex((name) =>
      [...name].sort().join('') === [...cols].sort().join(''));
    if (j < 0) throw new Error('bad edge in cube.txt');
    ep[i] = j;
    eo[i] = cols.indexOf(EDGE_NAMES[j][0]);
  }
  return { cp, co, ep, eo };
}

function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}

// ---------- coordinates ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CHOOSE = [];
for (let n = 0; n < 13; n++) {
  CHOOSE.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) CHOOSE[n][k] = k === 0 || k === n ? 1 : CHOOSE[n-1][k-1] + CHOOSE[n-1][k];
}

function twistOf(co) { let v = 0; for (let i = 6; i >= 0; i--) v = v * 3 + co[i]; return v; }
function flipOf(eo) { let v = 0; for (let i = 10; i >= 0; i--) v = v * 2 + eo[i]; return v; }
// Combination coordinate of the four UD-slice edge positions (goal: 8,9,10,11 -> 494).
function sliceOf(ep) {
  let v = 0, k = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { v += CHOOSE[i][k + 1]; k++; }
  return v;
}
function permOf(p) { // Lehmer code of a permutation of 0..n-1
  const n = p.length;
  let v = 0;
  for (let i = 0; i < n - 1; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    v += smaller * FACT[n - 1 - i];
  }
  return v;
}
function permFrom(v, n) {
  const pool = Array.from({ length: n }, (_, i) => i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = Math.floor(v / f);
    v -= d * f;
    p[i] = pool.splice(d, 1)[0];
  }
  return p;
}

// Representative partial cubies for each coordinate value, used to build
// move tables by decoding, applying a move, and re-encoding.
function cubieForTwist(v) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; sum += co[i]; v = Math.floor(v / 3); }
  co[7] = (3 - (sum % 3)) % 3;
  return { ...IDENTITY, co };
}
function cubieForFlip(v) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = v & 1; sum += eo[i]; v >>= 1; }
  eo[11] = sum & 1;
  return { ...IDENTITY, eo };
}
function cubieForSlice(v) {
  const pos = [];
  let k = 4;
  for (let i = 11; i >= 0 && k > 0; i--) {
    if (v >= CHOOSE[i][k]) { v -= CHOOSE[i][k]; pos.unshift(i); k--; }
  }
  const ep = new Array(12).fill(-1);
  pos.forEach((p, i) => { ep[p] = 8 + i; });
  let next = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = next++;
  return { ...IDENTITY, ep };
}

// ---------- tables ----------
function buildMoveTable(size, decode, encode, moveList) {
  const table = new Int32Array(size * moveList.length);
  for (let v = 0; v < size; v++) {
    const base = decode(v);
    for (let m = 0; m < moveList.length; m++) {
      table[v * moveList.length + m] = encode(compose(base, MOVES[moveList[m]]));
    }
  }
  return table;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const twistMove = buildMoveTable(2187, cubieForTwist, (c) => twistOf(c.co), ALL_MOVES);
const flipMove = buildMoveTable(2048, cubieForFlip, (c) => flipOf(c.eo), ALL_MOVES);
const sliceMove = buildMoveTable(495, cubieForSlice, (c) => sliceOf(c.ep), ALL_MOVES);
const cornerMove = buildMoveTable(40320,
  (v) => ({ ...IDENTITY, cp: permFrom(v, 8) }), (c) => permOf(c.cp), P2_MOVES);
const udEdgeMove = buildMoveTable(40320,
  (v) => ({ ...IDENTITY, ep: [...permFrom(v, 8), 8, 9, 10, 11] }),
  (c) => permOf(c.ep.slice(0, 8)), P2_MOVES);
const slicePermMove = buildMoveTable(24,
  (v) => ({ ...IDENTITY, ep: [0,1,2,3,4,5,6,7, ...permFrom(v, 4).map((x) => x + 8)] }),
  (c) => permOf(c.ep.slice(8).map((x) => x - 8)), P2_MOVES);

// Breadth-first pruning table over a pair of coordinates.
function buildPrune(sizeA, moveA, sizeB, moveB, startA, startB, nMoves) {
  const dist = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  const start = startA * sizeB + startB;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = Math.floor(cur / sizeB), b = cur - a * sizeB;
    const d = dist[cur] + 1;
    const aBase = a * nMoves, bBase = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveA[aBase + m] * sizeB + moveB[bBase + m];
      if (dist[nxt] < 0) { dist[nxt] = d; queue[tail++] = nxt; }
    }
  }
  return dist;
}
const pruneTwistSlice = buildPrune(2187, twistMove, 495, sliceMove, 0, 494, 18);
const pruneFlipSlice = buildPrune(2048, flipMove, 495, sliceMove, 0, 494, 18);
const pruneCornerSlice = buildPrune(40320, cornerMove, 24, slicePermMove, 0, 0, 10);
const pruneEdgeSlice = buildPrune(40320, udEdgeMove, 24, slicePermMove, 0, 0, 10);

// ---------- search ----------
// Opposite face pairs: U<->D, R<->L, F<->B.
const OPPOSITE = [3, 4, 5, 0, 1, 2];

let nodesLeft = 0;
let p1Order = Array.from({ length: 18 }, (_, i) => i); // phase-1 move exploration order
let bestMoves = null; // array of move indices, shortest total so far

// Phase 2: IDA* inside G1. Returns true when a solution within `limit`
// moves was found (recorded via the shared path arrays by the caller).
const p2Path = new Array(24);
function searchPhase2(cp, ep, sp, rem, prevFace, prevPrevFace, depth) {
  if (nodesLeft-- <= 0) return false;
  if (rem === 0) return cp === 0 && ep === 0 && sp === 0;
  const h = Math.max(pruneCornerSlice[cp * 24 + sp], pruneEdgeSlice[ep * 24 + sp]);
  if (h > rem) return false;
  if (h === 0) return false; // already solved with moves to spare: shorter split exists
  for (let m = 0; m < 10; m++) {
    const face = (P2_MOVES[m] / 3) | 0;
    if (face === prevFace) continue;
    if (face === prevPrevFace && OPPOSITE[face] === prevFace) continue;
    p2Path[depth] = P2_MOVES[m];
    if (searchPhase2(cornerMove[cp * 10 + m], udEdgeMove[ep * 10 + m],
                     slicePermMove[sp * 10 + m], rem - 1, face, prevFace, depth + 1)) {
      return true;
    }
    if (nodesLeft <= 0) return false;
  }
  return false;
}

// Try to complete a phase-1 prefix (length d1) with an optimal phase 2 that
// beats the current best total.
const p1Path = new Array(16);
function completeWithPhase2(cube, d1) {
  let state = cube;
  for (let i = 0; i < d1; i++) state = compose(state, MOVES[p1Path[i]]);
  const cp = permOf(state.cp);
  const ep = permOf(state.ep.slice(0, 8));
  const sp = permOf(state.ep.slice(8).map((x) => x - 8));
  const h = Math.max(pruneCornerSlice[cp * 24 + sp], pruneEdgeSlice[ep * 24 + sp]);
  const maxP2 = bestMoves.length - d1 - 1;
  const prevFace = d1 > 0 ? (p1Path[d1 - 1] / 3) | 0 : -1;
  const prevPrevFace = d1 > 1 ? (p1Path[d1 - 2] / 3) | 0 : -1;
  for (let limit = h; limit <= maxP2; limit++) {
    if (searchPhase2(cp, ep, sp, limit, prevFace, prevPrevFace, 0)) {
      bestMoves = [...p1Path.slice(0, d1), ...p2Path.slice(0, limit)];
      return;
    }
    if (nodesLeft <= 0) return;
  }
}

// Phase 1: enumerate every sequence of exactly `rem` moves reaching G1.
function searchPhase1(cube, twist, flip, slice, rem, prevFace, prevPrevFace, depth) {
  if (nodesLeft-- <= 0) return;
  const h = Math.max(pruneTwistSlice[twist * 495 + slice],
                     pruneFlipSlice[flip * 495 + slice]);
  if (h > rem) return;
  if (rem === 0) {
    if (h === 0) completeWithPhase2(cube, depth);
    return;
  }
  if (h === 0) return; // in G1 early; that prefix is a shorter phase 1
  // Even a zero-length phase 2 could not beat the best from here.
  if (depth + rem >= bestMoves.length) return;
  for (let oi = 0; oi < 18; oi++) {
    const m = p1Order[oi];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === prevPrevFace && OPPOSITE[face] === prevFace) continue;
    p1Path[depth] = m;
    searchPhase1(cube, twistMove[twist * 18 + m], flipMove[flip * 18 + m],
                 sliceMove[slice * 18 + m], rem - 1, face, prevFace, depth + 1);
    if (nodesLeft <= 0) return;
  }
}

// Search one view of a cube for a solution strictly shorter than `bound`,
// spending at most `budget` nodes. Returns the move list, or null.
function searchView(cube, budget, bound, orderSeed = 0) {
  // Diversify exploration order between views: rotate the move list by
  // whole faces so different views try different prefixes first.
  const shift = (orderSeed % 6) * 3;
  p1Order = Array.from({ length: 18 }, (_, i) => (i + shift) % 18);
  bestMoves = new Array(bound).fill(0);
  nodesLeft = budget;
  const twist = twistOf(cube.co), flip = flipOf(cube.eo), slice = sliceOf(cube.ep);
  const h = Math.max(pruneTwistSlice[twist * 495 + slice],
                     pruneFlipSlice[flip * 495 + slice]);
  for (let d1 = h; d1 < bestMoves.length && nodesLeft > 0; d1++) {
    searchPhase1(cube, twist, flip, slice, d1, -1, -1, 0);
    if (bestMoves.length <= d1 + 1) break; // cannot improve further
  }
  return bestMoves.length < bound ? bestMoves : null;
}

// Whole-cube rotations give three choices for which axis plays the UD role
// in phase 1. A view is built by rotating every sticker in space and then
// relabelling colours so the centres are standard again; a solution for the
// view maps back by applying the inverse colour relabelling to its faces.
const FACE_NORMAL = [[0,1,0],[1,0,0],[0,0,1],[0,-1,0],[-1,0,0],[0,0,-1]];
const FACE_UP = [[0,0,-1],[0,1,0],[0,1,0],[0,0,1],[0,1,0],[0,1,0]];
function faceletGeometry() {
  // For each of the 54 facelets: cubie coordinate and outward normal.
  const geo = [];
  for (let face = 0; face < 6; face++) {
    const n = FACE_NORMAL[face], up = FACE_UP[face];
    const dir = n.map((v) => -v); // viewing direction, from outside
    const right = [dir[1]*up[2]-dir[2]*up[1], dir[2]*up[0]-dir[0]*up[2], dir[0]*up[1]-dir[1]*up[0]];
    for (let slot = 0; slot < 9; slot++) {
      const row = Math.floor(slot / 3), col = slot % 3;
      const coord = [0, 1, 2].map((i) => n[i] + right[i] * (col - 1) + up[i] * (1 - row));
      geo.push({ coord, normal: n });
    }
  }
  return geo;
}
const GEOMETRY = faceletGeometry();
const FACE_LETTERS = 'URFDLB';
// Rotations about the F axis and the R axis (identity is handled separately).
const ROTATIONS = [
  ([x, y, z]) => [-y, x, z],
  ([x, y, z]) => [x, -z, y],
];
function rotatedView(facelets, rotate) {
  const targetOf = new Map();
  GEOMETRY.forEach((g, i) => targetOf.set(g.coord.join(',') + '|' + g.normal.join(','), i));
  // Colour relabelling: the colour whose centre lands on face g becomes g.
  const relabel = {};
  for (let face = 0; face < 6; face++) {
    const centre = GEOMETRY[face * 9 + 4];
    const dest = targetOf.get(rotate(centre.coord).join(',') + '|' + rotate(centre.normal).join(','));
    relabel[FACE_LETTERS[face]] = FACE_LETTERS[Math.floor(dest / 9)];
  }
  const out = new Array(54);
  GEOMETRY.forEach((g, i) => {
    const dest = targetOf.get(rotate(g.coord).join(',') + '|' + rotate(g.normal).join(','));
    out[dest] = relabel[facelets[i]];
  });
  // Inverse relabelling, for mapping solution faces back.
  const back = {};
  for (const [from, to] of Object.entries(relabel)) back[to] = from;
  return { facelets: out.join(''), back };
}

function solveOne(facelets) {
  const views = [{ facelets, back: null },
                 ...ROTATIONS.map((r) => rotatedView(facelets, r))];
  let best = null;
  const perView = Math.floor(NODE_BUDGET / (views.length * 2));
  views.forEach((view, viewIndex) => {
    const cube = parseCube(view.facelets);
    // Each view is searched directly and as its inverse (an inverse
    // solution inverts move-by-move in reverse order).
    for (const invert of [false, true]) {
      const target = invert ? invertCube(cube) : cube;
      const found = searchView(target, perView, best ? best.length : 23, viewIndex * 2 + (invert ? 1 : 0));
      if (!found) continue;
      let moves = invert
        ? found.slice().reverse().map((m) => ((m / 3) | 0) * 3 + (2 - (m % 3)))
        : found;
      if (view.back) {
        moves = moves.map((m) => FACE_LETTERS.indexOf(view.back[FACE_LETTERS[(m / 3) | 0]]) * 3 + (m % 3));
      }
      best = moves;
    }
  });
  return best ?? [];
}

function moveName(m) {
  const face = FACE_LETTERS[(m / 3) | 0];
  return m % 3 === 0 ? face : m % 3 === 1 ? face + '2' : face + "'";
}

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(inputDir).sort()) {
  const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
  const moves = solveOne(facelets);
  mkdirSync(join(outputDir, id), { recursive: true });
  writeFileSync(join(outputDir, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
