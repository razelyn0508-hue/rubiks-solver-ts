// Rubik's Cube solver for make.fun bounty "Build the best Rubik's Cube solver,
// 6 December 2026" (rubiks-cube-solver-01-run-20261206).
//
// Two-phase (Kociemba) solver written from scratch:
//   - cube geometry derived from 3D coordinates (facelet order U,R,F,D,L,B,
//     Kociemba's net), cubie moves derived from facelet permutations;
//   - phase 1 coordinates twist/flip/UD-slice with combined pruning tables;
//   - phase 2 coordinates corner/edge/slice permutations with pruning tables;
//   - phase 1 entries are enumerated by increasing depth and each is finished
//     with an optimal phase 2 search, keeping the shortest total solution
//     found within a deterministic node budget (never the wall clock, so two
//     executions write identical bytes).
//
// Interface (program/v1): reads /input/<instance>/cube.txt (54-letter
// facelet string) for instances i001..i010 and writes
// /output/<instance>/solution.txt with space-separated moves.

import * as fs from 'node:fs';
import * as path from 'node:path';

// ---------------------------------------------------------------- geometry
const FACE_LETTERS = ['U', 'R', 'F', 'D', 'L', 'B'];
const NORMALS = [
  [0, 1, 0], // U
  [1, 0, 0], // R
  [0, 0, 1], // F
  [0, -1, 0], // D
  [-1, 0, 0], // L
  [0, 0, -1], // B
];

const faceletPos = [];
const faceletNormal = [];
const faceletIndex = new Map(); // "x,y,z|nx,ny,nz" -> index
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let p;
      if (f === 0) p = [c - 1, 1, r - 1]; // U: top row is B side
      else if (f === 1) p = [1, 1 - r, 1 - c]; // R: left column is F side
      else if (f === 2) p = [c - 1, 1 - r, 1]; // F
      else if (f === 3) p = [c - 1, -1, 1 - r]; // D: top row is F side
      else if (f === 4) p = [-1, 1 - r, c - 1]; // L: left column is B side
      else p = [1 - c, 1 - r, -1]; // B: left column is R side
      const idx = faceletPos.length;
      faceletPos.push(p);
      faceletNormal.push(NORMALS[f]);
      faceletIndex.set(p.join(',') + '|' + NORMALS[f].join(','), idx);
    }
  }
}

function rotVec(a, v) {
  // rotate v by -90 degrees about unit axis a (clockwise seen from a's tip)
  const dot = a[0] * v[0] + a[1] * v[1] + a[2] * v[2];
  const cx = a[1] * v[2] - a[2] * v[1];
  const cy = a[2] * v[0] - a[0] * v[2];
  const cz = a[0] * v[1] - a[1] * v[0];
  return [a[0] * dot - cx, a[1] * dot - cy, a[2] * dot - cz];
}

// faceletMove[f][i] = facelet index the sticker at i moves to under face f CW
const faceletMove = [];
for (let f = 0; f < 6; f++) {
  const a = NORMALS[f];
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const p = faceletPos[i];
    const layer = p[0] * a[0] + p[1] * a[1] + p[2] * a[2];
    if (layer === 1) {
      const p2 = rotVec(a, p);
      const n2 = rotVec(a, faceletNormal[i]);
      perm[i] = faceletIndex.get(p2.join(',') + '|' + n2.join(','));
    } else {
      perm[i] = i;
    }
  }
  faceletMove.push(perm);
}

function applyFaceMoveToColors(col, f) {
  const out = new Array(54);
  const perm = faceletMove[f];
  for (let i = 0; i < 54; i++) out[perm[i]] = col[i];
  return out;
}

// moves 0..17: face = m/3, power = m%3 + 1 (1=CW, 2=half, 3=CCW)
function moveName(m) {
  const f = FACE_LETTERS[(m / 3) | 0];
  const p = m % 3;
  return p === 0 ? f : p === 1 ? f + '2' : f + "'";
}

function applyMovesToColors(col, moves) {
  let cur = col.slice();
  for (const m of moves) {
    const f = (m / 3) | 0;
    const p = (m % 3) + 1;
    for (let k = 0; k < p; k++) cur = applyFaceMoveToColors(cur, f);
  }
  return cur;
}

const SOLVED_COLORS = [];
for (let i = 0; i < 54; i++) SOLVED_COLORS.push(FACE_LETTERS[(i / 9) | 0]);

function isSolvedColors(col) {
  for (let i = 0; i < 54; i++) if (col[i] !== SOLVED_COLORS[i]) return false;
  return true;
}

// ------------------------------------------------------------------ cubies
const CORNER_POS = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
const EDGE_POS = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];

function faceOfNormal(n) {
  for (let f = 0; f < 6; f++) {
    if (NORMALS[f][0] === n[0] && NORMALS[f][1] === n[1] && NORMALS[f][2] === n[2]) return f;
  }
  return -1;
}

// corner slots in a chirality-consistent cyclic order, slot 0 = U/D facelet
const cornerSlots = CORNER_POS.map((p) => {
  const yN = [0, p[1], 0];
  const xN = [p[0], 0, 0];
  const zN = [0, 0, p[2]];
  const prod = p[0] * p[1] * p[2];
  const order = prod > 0 ? [yN, zN, xN] : [yN, xN, zN];
  return order.map((n) => faceletIndex.get(p.join(',') + '|' + n.join(',')));
});
// edge slots: slot 0 = primary facelet (U/D for UD edges, F/B for slice edges)
const edgeSlots = EDGE_POS.map((p) => {
  const normals = [];
  if (p[0] !== 0) normals.push([p[0], 0, 0]);
  if (p[1] !== 0) normals.push([0, p[1], 0]);
  if (p[2] !== 0) normals.push([0, 0, p[2]]);
  const primary = p[1] !== 0 ? [0, p[1], 0] : [0, 0, p[2]];
  normals.sort((a, b) => {
    const pa = a.join(',') === primary.join(',') ? 0 : 1;
    const pb = b.join(',') === primary.join(',') ? 0 : 1;
    return pa - pb;
  });
  return normals.map((n) => faceletIndex.get(p.join(',') + '|' + n.join(',')));
});

const cornerHomeColors = CORNER_POS.map((p, i) =>
  cornerSlots[i].map((idx) => FACE_LETTERS[faceOfNormal(faceletNormal[idx])]),
);
const edgeHomeColors = EDGE_POS.map((p, i) =>
  edgeSlots[i].map((idx) => FACE_LETTERS[faceOfNormal(faceletNormal[idx])]),
);
const cornerByColors = new Map();
cornerHomeColors.forEach((cols, i) => cornerByColors.set(cols.slice().sort().join(''), i));
const edgeByColors = new Map();
edgeHomeColors.forEach((cols, i) => edgeByColors.set(cols.slice().sort().join(''), i));
const edgePrimaryColor = edgeHomeColors.map((cols) => cols[0]);

function parseCube(col) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const cols = cornerSlots[i].map((idx) => col[idx]);
    cp[i] = cornerByColors.get(cols.slice().sort().join(''));
    co[i] = cols.findIndex((c) => c === 'U' || c === 'D');
  }
  for (let i = 0; i < 12; i++) {
    const cols = edgeSlots[i].map((idx) => col[idx]);
    ep[i] = edgeByColors.get(cols.slice().sort().join(''));
    eo[i] = cols[0] === edgePrimaryColor[ep[i]] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

function colorsFromCubie(cub) {
  const col = new Array(54);
  for (let i = 0; i < 8; i++) {
    const home = cornerHomeColors[cub.cp[i]];
    for (let k = 0; k < 3; k++) col[cornerSlots[i][(cub.co[i] + k) % 3]] = home[k];
  }
  for (let i = 0; i < 12; i++) {
    const home = edgeHomeColors[cub.ep[i]];
    col[edgeSlots[i][0]] = home[cub.eo[i]];
    col[edgeSlots[i][1]] = home[1 - cub.eo[i]];
  }
  for (let f = 0; f < 6; f++) col[f * 9 + 4] = FACE_LETTERS[f];
  return col;
}

function identityCubie() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// cubie multiplication: apply b after a
function multiply(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) & 1;
  }
  return { cp, co, ep, eo };
}

function multiplyInto(out, a, b) {
  for (let i = 0; i < 8; i++) {
    out.cp[i] = a.cp[b.cp[i]];
    out.co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    out.ep[i] = a.ep[b.ep[i]];
    out.eo[i] = (a.eo[b.ep[i]] + b.eo[i]) & 1;
  }
  return out;
}
function makeCubieScratch() {
  return { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
}
function copyCubieInto(out, a) {
  for (let i = 0; i < 8; i++) { out.cp[i] = a.cp[i]; out.co[i] = a.co[i]; }
  for (let i = 0; i < 12; i++) { out.ep[i] = a.ep[i]; out.eo[i] = a.eo[i]; }
  return out;
}
const cubieScratchA = makeCubieScratch();
const cubieScratchB = makeCubieScratch();
function applyMovesToCubieFast(cub, moves) {
  let cur = copyCubieInto(cubieScratchA, cub);
  let nxt = cubieScratchB;
  for (const m of moves) {
    multiplyInto(nxt, cur, moveCubie[m]);
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }
  return cur;
}

function inverseCubie(s) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) cp[s.cp[i]] = i;
  for (let i = 0; i < 8; i++) co[i] = (3 - s.co[cp[i]]) % 3;
  for (let i = 0; i < 12; i++) ep[s.ep[i]] = i;
  for (let i = 0; i < 12; i++) eo[i] = s.eo[ep[i]];
  return { cp, co, ep, eo };
}

const moveCubie = []; // 18 moves
for (let f = 0; f < 6; f++) {
  const quarter = parseCube(applyFaceMoveToColors(SOLVED_COLORS, f));
  let cur = identityCubie();
  for (let p = 0; p < 3; p++) {
    cur = multiply(cur, quarter);
    moveCubie.push(cur);
  }
}

function applyMovesToCubie(cub, moves) {
  let cur = cub;
  for (const m of moves) cur = multiply(cur, moveCubie[m]);
  return cur;
}

// -------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n < 13; n++) {
  BINOM.push(new Array(13).fill(0));
  BINOM[n][0] = 1;
  for (let k = 1; k <= n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}
function binom(n, k) {
  if (k < 0 || k > n || n < 0) return 0;
  return BINOM[n][k];
}

function twistCoord(cub) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + cub.co[i];
  return t;
}
function flipCoord(cub) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + cub.eo[i];
  return f;
}
function sliceCoord(cub) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (cub.ep[i] >= 8) pos.push(i);
  return binom(pos[0], 1) + binom(pos[1], 2) + binom(pos[2], 3) + binom(pos[3], 4);
}
const SLICE_GOAL = 494; // slice edges at positions 8,9,10,11

const POPCOUNT = new Uint8Array(256);
for (let i = 1; i < 256; i++) POPCOUNT[i] = POPCOUNT[i >> 1] + (i & 1);
function permRank(arr) {
  const n = arr.length;
  let rank = 0;
  let mask = (1 << n) - 1;
  for (let i = 0; i < n; i++) {
    const v = arr[i];
    const smaller = POPCOUNT[mask & ((1 << v) - 1)];
    rank += smaller * FACT[n - 1 - i];
    mask &= ~(1 << v);
  }
  return rank;
}
function permUnrank(rank, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const idx = Math.floor(rank / FACT[i]);
    rank -= idx * FACT[i];
    out.push(avail.splice(idx, 1)[0]);
  }
  return out;
}
function cornerPermCoord(cub) {
  return permRank(cub.cp);
}
function edgePermCoord(cub) {
  return permRank(cub.ep.slice(0, 8));
}
function slicePermCoord(cub) {
  return permRank(cub.ep.slice(8, 12).map((v) => v - 8));
}

// representative cubies for move-table generation
function cubieFromTwist(t) {
  const cub = identityCubie();
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    cub.co[i] = t % 3;
    sum += cub.co[i];
    t = (t / 3) | 0;
  }
  cub.co[7] = (3 - (sum % 3)) % 3;
  return cub;
}
function cubieFromFlip(f) {
  const cub = identityCubie();
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    cub.eo[i] = f & 1;
    sum += cub.eo[i];
    f >>= 1;
  }
  cub.eo[11] = sum & 1;
  return cub;
}
function cubieFromSlice(s) {
  const cub = identityCubie();
  const pos = [0, 0, 0, 0];
  let rank = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (binom(p + 1, k) <= rank) p++;
    pos[k - 1] = p;
    rank -= binom(p, k);
  }
  const isSlicePos = new Set(pos);
  let ud = 0;
  let sl = 8;
  for (let i = 0; i < 12; i++) cub.ep[i] = isSlicePos.has(i) ? sl++ : ud++;
  return cub;
}
function cubieFromCornerPerm(c) {
  const cub = identityCubie();
  cub.cp = permUnrank(c, 8);
  return cub;
}
function cubieFromEdgePerm(e) {
  const cub = identityCubie();
  const p = permUnrank(e, 8);
  for (let i = 0; i < 8; i++) cub.ep[i] = p[i];
  return cub;
}
function cubieFromSlicePerm(sp) {
  const cub = identityCubie();
  const p = permUnrank(sp, 4);
  for (let i = 0; i < 4; i++) cub.ep[8 + i] = 8 + p[i];
  return cub;
}

// ------------------------------------------------------------ move tables
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2
let twistMove, flipMove, sliceMove, cornerMove, edgeMove, slicePermMove;
let cornerMove18, p1CornerSliceLB;
let p1TwistSlice, p1FlipSlice, p1TwistFlip, p2CornerSlice, p2EdgeSlice;
let tablesReady = false;

const CONFIG = { useLBTable: false, maxVariants: 6, orderedDFS: false, poolNodes: 140000000, pdbDepth: 7, allocPow: 2, maxD1: 99 };
export { CONFIG };

function initTables() {
  if (tablesReady) return;
  twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const cub = cubieFromTwist(t);
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistCoord(multiply(cub, moveCubie[m]));
  }
  flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const cub = cubieFromFlip(f);
    for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipCoord(multiply(cub, moveCubie[m]));
  }
  sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const cub = cubieFromSlice(s);
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceCoord(multiply(cub, moveCubie[m]));
  }
  cornerMove = new Uint16Array(40320 * 10);
  for (let c = 0; c < 40320; c++) {
    const cub = cubieFromCornerPerm(c);
    for (let i = 0; i < 10; i++) cornerMove[c * 10 + i] = cornerPermCoord(multiply(cub, moveCubie[P2_MOVES[i]]));
  }
  edgeMove = new Uint16Array(40320 * 10);
  for (let e = 0; e < 40320; e++) {
    const cub = cubieFromEdgePerm(e);
    for (let i = 0; i < 10; i++) edgeMove[e * 10 + i] = edgePermCoord(multiply(cub, moveCubie[P2_MOVES[i]]));
  }
  slicePermMove = new Uint16Array(24 * 10);
  for (let s = 0; s < 24; s++) {
    const cub = cubieFromSlicePerm(s);
    for (let i = 0; i < 10; i++) slicePermMove[s * 10 + i] = slicePermCoord(multiply(cub, moveCubie[P2_MOVES[i]]));
  }

  // pruning tables by BFS
  p1TwistSlice = bfsPair(2187, 495, twistMove, sliceMove, 18, 0, SLICE_GOAL);
  p1FlipSlice = bfsPair(2048, 495, flipMove, sliceMove, 18, 0, SLICE_GOAL);
  p1TwistFlip = bfsPair(2187, 2048, twistMove, flipMove, 18, 0, 0);
  p2CornerSlice = bfsPair(40320, 24, cornerMove, slicePermMove, 10, 0, 0);
  p2EdgeSlice = bfsPair(40320, 24, edgeMove, slicePermMove, 10, 0, 0);

  // Combined phase-1 + phase-2 lower bound over (cornerPerm, slice):
  // T[cp][slice] = min over paths bringing slice to goal of
  // (path length + phase-2 corner distance of the entry corner perm).
  // Any completion of the current branch costs at least depth + T, so
  // branches with depth + T >= bestLen cannot improve the incumbent.
  cornerMove18 = new Uint16Array(40320 * 18);
  const scratch = makeCubieScratch();
  for (let c = 0; c < 40320; c++) {
    const cub = cubieFromCornerPerm(c);
    for (let m = 0; m < 18; m++) {
      multiplyInto(scratch, cub, moveCubie[m]);
      cornerMove18[c * 18 + m] = cornerPermCoord(scratch);
    }
  }
  const cornerPhase2Dist = bfsSingle(40320, cornerMove, 10, 0);
  p1CornerSliceLB = CONFIG.useLBTable
    ? dialCornerSlice(cornerPhase2Dist)
    : new Uint8Array(40320 * 495);
  cornerDist18 = bfsSingle(40320, cornerMove18, 18, 0);
  udOrderMove18 = new Uint16Array(40320 * 18);
  for (let u = 0; u < 40320; u++) {
    const cub = cubieFromUdOrder(u);
    for (let m = 0; m < 18; m++) {
      multiplyInto(scratch, cub, moveCubie[m]);
      udOrderMove18[u * 18 + m] = udOrderCoord(scratch);
    }
  }
  udOrderDist = bfsSingle(40320, udOrderMove18, 18, 0);
  buildPhase1PDB(CONFIG.pdbDepth);
  tablesReady = true;
}

let cornerDist18 = null;
let udOrderMove18 = null;
let udOrderDist = null;

function udOrderCoord(cub) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (cub.ep[i] < 8) seq.push(cub.ep[i]);
  return permRank(seq);
}
function cubieFromUdOrder(u) {
  const cub = identityCubie();
  const p = permUnrank(u, 8);
  for (let i = 0; i < 8; i++) cub.ep[i] = p[i];
  return cub;
}

// Admissible lower bound on the optimal solution length of a cubie state:
// max of phase-1 distance (pairwise tables + PDB), corner-permutation
// distance and UD-edge-order distance (both 18-move BFS tables).
function cubeHeuristic(cub) {
  const t = twistCoord(cub);
  const f = flipCoord(cub);
  const s = sliceCoord(cub);
  let h = p1TwistSlice[t * 495 + s];
  const h2 = p1FlipSlice[f * 495 + s];
  if (h2 > h) h = h2;
  const h3 = p1TwistFlip[t * 2048 + f];
  if (h3 > h) h = h3;
  if (h <= pdbDepthUsed + 1) {
    const pd = pdbDist(t, f, s);
    if (pd > h) h = pd;
  }
  const cd = cornerDist18[cornerPermCoord(cub)];
  if (cd > h) h = cd;
  const ed = udOrderDist[udOrderCoord(cub)];
  if (ed > h) h = ed;
  if (t === 0 && f === 0 && s === SLICE_GOAL) {
    const c = cornerPermCoord(cub);
    const e = edgePermCoord(cub);
    const sp = slicePermCoord(cub);
    const p2 = Math.max(p2CornerSlice[c * 24 + sp], p2EdgeSlice[e * 24 + sp]);
    if (p2 > h) h = p2;
  }
  return h;
}

function isSolvedCubie(cub) {
  for (let i = 0; i < 8; i++) if (cub.cp[i] !== i || cub.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (cub.ep[i] !== i || cub.eo[i] !== 0) return false;
  return true;
}

// Optimal IDA* search for a solution of length <= maxDepth. Used to
// shorten windows of two-phase solutions, where the relative cube is
// within ~12 moves of solved. Returns { moves, nodes } or null.
function solveOptimalIDA(cub, maxDepth, nodeBudget) {
  const ctx = { nodes: 0, budget: nodeBudget, aborted: false, nextBound: Infinity };
  const path = new Array(24);
  const cubies = [];
  for (let i = 0; i <= 24; i++) cubies.push(makeCubieScratch());
  copyCubieInto(cubies[0], cub);
  let bound = cubeHeuristic(cub);
  while (bound <= maxDepth && !ctx.aborted) {
    ctx.nextBound = Infinity;
    if (dfsIDA(0, bound, -1, -1, -1, path, cubies, ctx)) {
      return { moves: path.slice(0, ctx.foundDepth), nodes: ctx.nodes };
    }
    if (ctx.nextBound === Infinity) break;
    bound = ctx.nextBound;
  }
  return null;
}

function dfsIDA(depth, bound, prevFace, prevAxis, prevPrevAxis, path, cubies, ctx) {
  if (ctx.aborted) return false;
  ctx.nodes++;
  if (ctx.nodes > ctx.budget) {
    ctx.aborted = true;
    return false;
  }
  const cub = cubies[depth];
  if (isSolvedCubie(cub)) {
    ctx.foundDepth = depth;
    return true;
  }
  const h = cubeHeuristic(cub);
  if (depth + h > bound) {
    if (depth + h < ctx.nextBound) ctx.nextBound = depth + h;
    return false;
  }
  if (depth === bound) return false;
  for (let m = 0; m < 18; m++) {
    if (!canUseFast(m, prevFace, prevAxis, prevPrevAxis)) continue;
    multiplyInto(cubies[depth + 1], cub, moveCubie[m]);
    path[depth] = m;
    if (dfsIDA(depth + 1, bound, MOVE_FACE[m], MOVE_AXIS[m], prevAxis, path, cubies, ctx)) return true;
    if (ctx.aborted) return false;
  }
  return false;
}

// Exact phase-1 distance pattern database: BFS from the G1 goal over
// (twist, flip, slice) states up to a fixed depth, stored in an open-
// addressing hash table. States in the table get their exact projected
// distance; states absent are at distance > depth. Both are admissible
// and stronger than the pairwise tables near the goal.
let pdbKeys = null;
let pdbDists = null;
let pdbMask = 0;
let pdbShift = 0;
let pdbDepthUsed = 0;
function buildPhase1PDB(depth) {
  pdbDepthUsed = depth;
  const capacity = depth <= 5 ? 1 << 20 : depth <= 6 ? 1 << 22 : 1 << 25;
  pdbKeys = new Uint32Array(capacity).fill(0xffffffff);
  pdbDists = new Uint8Array(capacity);
  pdbMask = capacity - 1;
  pdbShift = 32 - Math.log2(capacity);
  const queue = new Uint32Array(Math.min(capacity, 1 << 24));
  let tail = 0;
  const insert = (key, d) => {
    let idx = (Math.imul(key, 2654435761) >>> 0) >>> pdbShift;
    while (true) {
      const cur = pdbKeys[idx];
      if (cur === 0xffffffff) {
        pdbKeys[idx] = key;
        pdbDists[idx] = d;
        return true;
      }
      if (cur === key) return false;
      idx = (idx + 1) & pdbMask;
    }
  };
  insert(SLICE_GOAL, 0);
  queue[tail++] = SLICE_GOAL;
  let levelStart = 0;
  for (let d = 1; d <= depth; d++) {
    const levelEnd = tail;
    for (let qi = levelStart; qi < levelEnd; qi++) {
      const key = queue[qi];
      const s = key % 495;
      const tmp = (key / 495) | 0;
      const f = tmp % 2048;
      const t = (tmp / 2048) | 0;
      const tBase = t * 18;
      const fBase = f * 18;
      const sBase = s * 18;
      for (let m = 0; m < 18; m++) {
        const nkey = (twistMove[tBase + m] * 2048 + flipMove[fBase + m]) * 495 + sliceMove[sBase + m];
        if (insert(nkey, d)) queue[tail++] = nkey;
      }
    }
    levelStart = levelEnd;
  }
}
function pdbDist(t, f, s) {
  const key = (t * 2048 + f) * 495 + s;
  let idx = (Math.imul(key, 2654435761) >>> 0) >>> pdbShift;
  while (true) {
    const cur = pdbKeys[idx];
    if (cur === key) return pdbDists[idx];
    if (cur === 0xffffffff) return pdbDepthUsed + 1;
    idx = (idx + 1) & pdbMask;
  }
}

function bfsSingle(size, moveTable, nMoves, start) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur] + 1;
    const base = cur * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveTable[base + m];
      if (dist[nxt] === 255) {
        dist[nxt] = d;
        queue[tail++] = nxt;
      }
    }
  }
  return dist;
}

// Dial's algorithm (bucket Dijkstra) on (cornerPerm, slice) states.
// Sources: (cp, SLICE_GOAL) with initial distance cornerPhase2Dist[cp].
function dialCornerSlice(cornerPhase2Dist) {
  const SIZE = 40320 * 495;
  const dist = new Uint8Array(SIZE).fill(255);
  const cpScaled = new Uint32Array(40320 * 18);
  for (let i = 0; i < 40320 * 18; i++) cpScaled[i] = cornerMove18[i] * 495;
  const SM = sliceMove;
  const buckets = [];
  for (let i = 0; i < 64; i++) buckets.push([]);
  for (let cp = 0; cp < 40320; cp++) {
    const idx = cp * 495 + SLICE_GOAL;
    const d = cornerPhase2Dist[cp];
    dist[idx] = d;
    buckets[d].push(idx);
  }
  for (let d = 0; d < 64; d++) {
    const bucket = buckets[d];
    for (let bi = 0; bi < bucket.length; bi++) {
      const cur = bucket[bi];
      if (dist[cur] !== d) continue;
      const cp = (cur / 495) | 0;
      const s = cur - cp * 495;
      const cpBase = cp * 18;
      const sBase = s * 18;
      const nd = d + 1;
      for (let m = 0; m < 18; m++) {
        const nidx = cpScaled[cpBase + m] + SM[sBase + m];
        if (dist[nidx] > nd) {
          dist[nidx] = nd;
          buckets[nd].push(nidx);
        }
      }
    }
  }
  return dist;
}

function bfsPair(sizeA, sizeB, moveA, moveB, nMoves, startA, startB) {
  const dist = new Uint8Array(sizeA * sizeB).fill(255);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0;
  let tail = 0;
  const start = startA * sizeB + startB;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0;
    const b = cur - a * sizeB;
    const d = dist[cur] + 1;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const idx = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (dist[idx] === 255) {
        dist[idx] = d;
        queue[tail++] = idx;
      }
    }
  }
  return dist;
}

// ------------------------------------------------------------------ search
function faceOf(m) {
  return (m / 3) | 0;
}
function axisOfFace(f) {
  return f % 3;
}

function reduceMoves(moves) {
  let arr = moves.slice();
  let changed = true;
  while (changed) {
    changed = false;
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      const m = arr[i];
      if (out.length > 0 && faceOf(out[out.length - 1]) === faceOf(m)) {
        const prev = out.pop();
        const exp = ((prev % 3) + 1 + ((m % 3) + 1)) % 4;
        if (exp !== 0) out.push(faceOf(m) * 3 + (exp - 1));
        changed = true;
      } else if (
        out.length > 1 &&
        faceOf(out[out.length - 2]) === faceOf(m) &&
        axisOfFace(faceOf(out[out.length - 1])) === axisOfFace(faceOf(m))
      ) {
        // A B A pattern with B on the same axis: B commutes with A, merge the As
        const b = out.pop();
        const a = out.pop();
        const exp = ((a % 3) + 1 + ((m % 3) + 1)) % 4;
        if (exp !== 0) out.push(faceOf(m) * 3 + (exp - 1));
        out.push(b);
        changed = true;
      } else {
        out.push(m);
      }
    }
    arr = out;
  }
  return arr;
}

const phase2Cache = new Map(); // key -> {lb, ub, moves}: proven lb <= optimal <= ub

// per-depth scratch for move ordering (depth <= 24); separate sets for the
// two searches because phase 2 runs inside phase 1's G1 callback
function makeCandSet() {
  return {
    move: Array.from({ length: 32 }, () => new Int32Array(18)),
    dist: Array.from({ length: 32 }, () => new Int32Array(18)),
    a: Array.from({ length: 32 }, () => new Int32Array(18)),
    b: Array.from({ length: 32 }, () => new Int32Array(18)),
    c: Array.from({ length: 32 }, () => new Int32Array(18)),
    d: Array.from({ length: 32 }, () => new Int32Array(18)),
    e: Array.from({ length: 32 }, () => new Int32Array(18)),
  };
}
const cand1 = makeCandSet();
const cand2 = makeCandSet();


const bucketCounts = new Int32Array(24);
function bucketSort(set, tmp, depth, n) {
  bucketCounts.fill(0);
  const ds = set.dist[depth];
  for (let i = 0; i < n; i++) bucketCounts[ds[i]]++;
  let offset = 0;
  for (let d = 0; d < 24; d++) {
    const cnt = bucketCounts[d];
    bucketCounts[d] = offset;
    offset += cnt;
  }
  const mv = set.move[depth], ca = set.a[depth], cb = set.b[depth], cc = set.c[depth], cd = set.d[depth], ce = set.e[depth];
  const tmv = tmp.move[depth], tca = tmp.a[depth], tcb = tmp.b[depth], tcc = tmp.c[depth], tcd = tmp.d[depth], tce = tmp.e[depth], tds = tmp.dist[depth];
  for (let i = 0; i < n; i++) {
    const pos = bucketCounts[ds[i]]++;
    tmv[pos] = mv[i]; tca[pos] = ca[i]; tcb[pos] = cb[i]; tcc[pos] = cc[i]; tcd[pos] = cd[i]; tce[pos] = ce[i]; tds[pos] = ds[i];
  }
  return tmp;
}
const tmp1 = makeCandSet();
const tmp2 = makeCandSet();

const MOVE_FACE = new Int32Array(18);
const MOVE_AXIS = new Int32Array(18);
for (let m = 0; m < 18; m++) {
  MOVE_FACE[m] = (m / 3) | 0;
  MOVE_AXIS[m] = MOVE_FACE[m] % 3;
}
function canUseFast(m, prevFace, prevAxis, prevPrevAxis) {
  const f = MOVE_FACE[m];
  if (f === prevFace) return false;
  const ax = MOVE_AXIS[m];
  if (ax === prevAxis) {
    if (ax === prevPrevAxis) return false;
    if (f < prevFace) return false;
  }
  return true;
}

// Precomputed allowed-move lists per (prevFace, prevAxis, prevPrevAxis)
// code, so the hot DFS loops iterate only legal moves.
const ALLOWED18 = [];
const ALLOWED_P2 = [];
const ORDER_KEYS = [
  (m) => m,
  (m) => -m,
  (m) => (m * 7) % 18,
  (m) => (m * 11 + 5) % 18,
];
const ALLOWED18_ORDERS = ORDER_KEYS.map(() => []);
for (let pf = -1; pf < 6; pf++) {
  for (let pa = -1; pa < 3; pa++) {
    for (let ppa = -1; ppa < 3; ppa++) {
      const code = (pf + 1) * 16 + (pa + 1) * 4 + (ppa + 1);
      const list18 = [];
      for (let m = 0; m < 18; m++) if (canUseFast(m, pf, pa, ppa)) list18.push(m);
      ALLOWED18[code] = Int8Array.from(list18);
      for (let o = 0; o < ORDER_KEYS.length; o++) {
        ALLOWED18_ORDERS[o][code] = Int8Array.from([...list18].sort((a, b) => ORDER_KEYS[o](a) - ORDER_KEYS[o](b)));
      }
      const listP2 = [];
      for (let i = 0; i < 10; i++) if (canUseFast(P2_MOVES[i], pf, pa, ppa)) listP2.push(i);
      ALLOWED_P2[code] = Int8Array.from(listP2);
    }
  }
}
function prevCodeOf(prevFace, prevAxis, prevPrevAxis) {
  return (prevFace + 1) * 16 + (prevAxis + 1) * 4 + (prevPrevAxis + 1);
}

const phase2TT = new Map(); // (c,e,sp,prevCode) -> largest remaining depth proven insufficient

function dfs2(c, e, sp, depth, bound, prevFace, prevAxis, prevPrevAxis, path, ctx) {
  if (ctx.aborted) return false;
  ctx.nodes++;
  if (ctx.nodes > ctx.budget) {
    ctx.aborted = true;
    return false;
  }
  const CS = p2CornerSlice;
  const ES = p2EdgeSlice;
  const d1 = CS[c * 24 + sp];
  const d2 = ES[e * 24 + sp];
  const d = d1 > d2 ? d1 : d2;
  if (d === 0) return true;
  const remaining = bound - depth;
  if (d > remaining) {
    if (depth + d < ctx.nextBound) ctx.nextBound = depth + d;
    return false;
  }
  if (depth === bound) return false;
  const prevCode = (prevFace + 1) * 16 + (prevAxis + 1) * 4 + (prevPrevAxis + 1);
  const key = ((c * 40320 + e) * 24 + sp) * 112 + prevCode;
  const proven = phase2TT.get(key);
  if (proven !== undefined && proven >= remaining) {
    if (depth + proven + 1 < ctx.nextBound) ctx.nextBound = depth + proven + 1;
    return false;
  }
  const cBase = c * 10;
  const eBase = e * 10;
  const sBase = sp * 10;
  const rem1 = remaining - 1;
  let found = false;
  if (!ctx.ordered) {
    const allowed = ALLOWED_P2[prevCode];
    for (let ai = 0; ai < allowed.length; ai++) {
      const i = allowed[ai];
      const m = P2_MOVES[i];
      const nc = cornerMove[cBase + i];
      const ne = edgeMove[eBase + i];
      const nsp = slicePermMove[sBase + i];
      let nd = CS[nc * 24 + nsp];
      const nd2 = ES[ne * 24 + nsp];
      if (nd2 > nd) nd = nd2;
      if (nd > rem1) {
        if (depth + 1 + nd < ctx.nextBound) ctx.nextBound = depth + 1 + nd;
        continue;
      }
      path[depth] = m;
      if (dfs2(nc, ne, nsp, depth + 1, bound, MOVE_FACE[m], MOVE_AXIS[m], prevAxis, path, ctx)) {
        found = true;
        break;
      }
      if (ctx.aborted) return false;
    }
  } else {
    let n = 0;
    const allowed = ALLOWED_P2[prevCode];
    for (let ai = 0; ai < allowed.length; ai++) {
      const i = allowed[ai];
      const nc = cornerMove[cBase + i];
      const ne = edgeMove[eBase + i];
      const nsp = slicePermMove[sBase + i];
      let nd = CS[nc * 24 + nsp];
      const nd2 = ES[ne * 24 + nsp];
      if (nd2 > nd) nd = nd2;
      if (nd > rem1) {
        if (depth + 1 + nd < ctx.nextBound) ctx.nextBound = depth + 1 + nd;
        continue;
      }
      cand2.move[depth][n] = i;
      cand2.dist[depth][n] = nd;
      cand2.a[depth][n] = nc;
      cand2.b[depth][n] = ne;
      cand2.c[depth][n] = nsp;
      n++;
    }
    bucketSort(cand2, tmp2, depth, n);
    for (let k = 0; k < n; k++) {
      const i = tmp2.move[depth][k];
      const m = P2_MOVES[i];
      path[depth] = m;
      if (dfs2(tmp2.a[depth][k], tmp2.b[depth][k], tmp2.c[depth][k], depth + 1, bound, MOVE_FACE[m], MOVE_AXIS[m], prevAxis, path, ctx)) {
        found = true;
        break;
      }
      if (ctx.aborted) return false;
    }
  }
  if (!found && !ctx.aborted) {
    if (proven === undefined || remaining > proven) {
      if (phase2TT.size > 4000000) phase2TT.clear();
      phase2TT.set(key, remaining);
    }
  }
  return found;
}

function phase2PathLength(c, e, sp, path) {
  let cc = c, ee = e, ss = sp;
  let len = 0;
  while (!(cc === 0 && ee === 0 && ss === 0)) {
    const i = P2_MOVES.indexOf(path[len]);
    cc = cornerMove[cc * 10 + i];
    ee = edgeMove[ee * 10 + i];
    ss = slicePermMove[ss * 10 + i];
    len++;
  }
  return len;
}

function makeSubCtx(ctx, cap, ordered) {
  return { nodes: 0, budget: Math.min(cap, Math.max(0, ctx.budget - ctx.nodes)), aborted: false, ordered: !!ordered, nextBound: Infinity };
}
function absorbSubCtx(ctx, sub) {
  ctx.nodes += sub.nodes;
  ctx.p2Nodes = (ctx.p2Nodes || 0) + sub.nodes;
  if (ctx.nodes > ctx.budget) ctx.aborted = true;
}

// Phase 2 solution with length <= limit, or null. With quick=true any
// solution is accepted (used for the first incumbent); otherwise the search
// proves optimality up to a per-entry node cap and caches proven bounds, so
// one hard G1 entry cannot eat the whole variant budget.
function solvePhase2(c, e, sp, limit, ctx, quick) {
  const key = (c * 40320 + e) * 24 + sp;
  const p2lb0 = Math.max(p2CornerSlice[c * 24 + sp], p2EdgeSlice[e * 24 + sp]);
  let entry = phase2Cache.get(key);
  if (!entry) {
    entry = { lb: p2lb0, ub: Infinity, moves: null };
    phase2Cache.set(key, entry);
  }
  if (entry.lb > limit) return null;
  if (entry.moves && entry.lb >= entry.ub) return entry.ub <= limit ? entry.moves : null;
  const path = new Array(24);
  if (quick) {
    if (entry.moves) return entry.moves;
    // tight bounds in steps of two: guided like IDA* but without proving
    // every intermediate bound, and a small cap per step so a hard entry
    // is skipped in favour of the next phase-1 entry
    for (let slack = 0; slack <= 12; slack += 2) {
      const bound = Math.min(20, Math.max(entry.lb, p2lb0) + slack);
      const sub = makeSubCtx(ctx, 150000, true);
      const found = dfs2(c, e, sp, 0, bound, -1, -1, -1, path, sub);
      absorbSubCtx(ctx, sub);
      if (found) {
        const len = phase2PathLength(c, e, sp, path);
        entry.ub = len;
        entry.moves = path.slice(0, len);
        return entry.moves;
      }
      if (sub.aborted) return null;
      entry.lb = Math.max(entry.lb, bound + 1);
      if (bound >= 20) break;
    }
    return null;
  }
  const target = Math.min(limit, entry.ub - 1);
  const sub = makeSubCtx(ctx, ctx.phase2Cap, false);
  let bound = Math.max(entry.lb, p2lb0);
  while (bound <= target) {
    sub.nextBound = Infinity;
    if (dfs2(c, e, sp, 0, bound, -1, -1, -1, path, sub)) {
      const len = phase2PathLength(c, e, sp, path);
      entry.lb = len;
      entry.ub = len;
      entry.moves = path.slice(0, len);
      absorbSubCtx(ctx, sub);
      return entry.moves;
    }
    if (sub.aborted) {
      entry.lb = Math.max(entry.lb, bound);
      ctx.phase2Incomplete = true;
      absorbSubCtx(ctx, sub);
      return entry.ub <= limit ? entry.moves : null;
    }
    entry.lb = Math.max(entry.lb, bound + 1);
    bound = sub.nextBound === Infinity ? bound + 1 : Math.max(bound + 1, sub.nextBound);
  }
  entry.lb = Math.max(entry.lb, target + 1);
  absorbSubCtx(ctx, sub);
  return entry.ub <= limit ? entry.moves : null;
}

function dfs1(t, f, s, cp, uo, depth, bound, prevFace, prevAxis, prevPrevAxis, path, ctx, onG1) {
  if (ctx.aborted || ctx.stop || ctx.abortedD1) return;
  ctx.nodes++;
  if (ctx.nodes > ctx.budget) {
    ctx.aborted = true;
    return;
  }
  if (ctx.nodes > ctx.d1End) {
    ctx.abortedD1 = true;
    return;
  }
  const TS = p1TwistSlice;
  const FS = p1FlipSlice;
  const TF = p1TwistFlip;
  const LB = p1CornerSliceLB;
  let d = TS[t * 495 + s];
  const d2 = FS[f * 495 + s];
  if (d2 > d) d = d2;
  const d3 = TF[t * 2048 + f];
  if (d3 > d) d = d3;
  if (d > bound - depth) return;
  if (bound - depth <= pdbDepthUsed && d >= bound - depth - 4) {
    const pd = pdbDist(t, f, s);
    if (pd > d) d = pd;
    if (d > bound - depth) return;
  }
  if (CONFIG.useLBTable && ctx.bestLen !== Infinity && depth + LB[cp * 495 + s] >= ctx.bestLen) return;
  if (ctx.bestLen !== Infinity && depth + cornerDist18[cp] >= ctx.bestLen) return;
  if (ctx.bestLen !== Infinity && depth + udOrderDist[uo] >= ctx.bestLen) return;
  if (depth === bound) {
    if (t === 0 && f === 0 && s === SLICE_GOAL) onG1(path.slice(0, depth));
    return;
  }
  const tBase = t * 18;
  const fBase = f * 18;
  const sBase = s * 18;
  const cpBase = cp * 18;
  const uoBase = uo * 18;
  const remaining = bound - depth - 1;
  if (!CONFIG.orderedDFS) {
    const allowed = ALLOWED18_ORDERS[ctx.order || 0][prevCodeOf(prevFace, prevAxis, prevPrevAxis)];
    for (let ai = 0; ai < allowed.length; ai++) {
      const m = allowed[ai];
      path[depth] = m;
      dfs1(twistMove[tBase + m], flipMove[fBase + m], sliceMove[sBase + m], cornerMove18[cpBase + m], udOrderMove18[uoBase + m], depth + 1, bound, MOVE_FACE[m], MOVE_AXIS[m], prevAxis, path, ctx, onG1);
      if (ctx.aborted || ctx.stop || ctx.abortedD1) return;
    }
    return;
  }
  let n = 0;
  const allowed = ALLOWED18_ORDERS[ctx.order || 0][prevCodeOf(prevFace, prevAxis, prevPrevAxis)];
  for (let ai = 0; ai < allowed.length; ai++) {
    const m = allowed[ai];
    const nt = twistMove[tBase + m];
    const nf = flipMove[fBase + m];
    const ns = sliceMove[sBase + m];
    let nd = TS[nt * 495 + ns];
    if (nd > remaining) continue;
    const nd2 = FS[nf * 495 + ns];
    if (nd2 > nd) nd = nd2;
    if (nd > remaining) continue;
    const nd3 = TF[nt * 2048 + nf];
    if (nd3 > nd) nd = nd3;
    if (nd > remaining) continue;
    const ncp = cornerMove18[cpBase + m];
    const nuo = udOrderMove18[uoBase + m];
    const nlb = LB[ncp * 495 + ns];
    if (nlb > nd) nd = nlb;
    const ncd = cornerDist18[ncp];
    if (ncd > nd) nd = ncd;
    const ned = udOrderDist[nuo];
    if (ned > nd) nd = ned;
    if (ctx.bestLen !== Infinity && depth + 1 + nd >= ctx.bestLen) continue;
    cand1.move[depth][n] = m;
    cand1.dist[depth][n] = nd;
    cand1.a[depth][n] = nt;
    cand1.b[depth][n] = nf;
    cand1.c[depth][n] = ns;
    cand1.d[depth][n] = ncp;
    cand1.e[depth][n] = nuo;
    n++;
  }
  bucketSort(cand1, tmp1, depth, n);
  for (let k = 0; k < n; k++) {
    if (ctx.bestLen !== Infinity && depth + 1 + tmp1.dist[depth][k] >= ctx.bestLen) continue;
    const m = tmp1.move[depth][k];
    path[depth] = m;
    dfs1(tmp1.a[depth][k], tmp1.b[depth][k], tmp1.c[depth][k], tmp1.d[depth][k], tmp1.e[depth][k], depth + 1, bound, MOVE_FACE[m], MOVE_AXIS[m], prevAxis, path, ctx, onG1);
    if (ctx.aborted || ctx.stop || ctx.abortedD1) return;
  }
}

// Solve one cubie state with the UD two-phase search.
// bound: only solutions shorter than bound are sought (Infinity = any).
// Returns { best, completed, nodes }: completed means the enumeration over
// every phase-1 entry that could beat the bound ran to the end, so no
// shorter two-phase solution exists for this state.
function solveTwoPhase(cub, nodeBudget, bound, order = 0) {
  const t0 = twistCoord(cub);
  const f0 = flipCoord(cub);
  const s0 = sliceCoord(cub);
  const cp0 = cornerPermCoord(cub);
  const uo0 = udOrderCoord(cub);
  const p1lb = Math.max(p1TwistSlice[t0 * 495 + s0], p1FlipSlice[f0 * 495 + s0], p1TwistFlip[t0 * 2048 + f0]);
  const ctx = {
    nodes: 0,
    budget: nodeBudget,
    aborted: false,
    stop: false,
    bestLen: bound,
    best: null,
    phase2Cap: Math.max(200000, Math.floor(nodeBudget / 10)),
    phase2Incomplete: false,
    d1End: Infinity,
    abortedD1: false,
    order,
  };
  const path = new Array(32);

  const considerG1 = (p1) => {
    ctx.g1Entries = (ctx.g1Entries || 0) + 1;
    const g1 = applyMovesToCubieFast(cub, p1);
    const c = cornerPermCoord(g1);
    const e = edgePermCoord(g1);
    const sp = slicePermCoord(g1);
    const p2lb = Math.max(p2CornerSlice[c * 24 + sp], p2EdgeSlice[e * 24 + sp]);
    if (p1.length + p2lb >= ctx.bestLen) return;
    const limit = ctx.bestLen === Infinity ? 20 : ctx.bestLen - 1 - p1.length;
    const p2 = solvePhase2(c, e, sp, limit, ctx, false);
    if (p2) {
      const cand = reduceMoves(p1.concat(p2));
      if (cand.length < ctx.bestLen) {
        ctx.bestLen = cand.length;
        ctx.best = cand;
      }
    }
  };

  if (bound === Infinity) {
    // first solution: smallest phase-1 depth, optimal phase 2 with a small
    // per-entry cap so one hard entry cannot eat the whole budget
    ctx.stop = false;
    ctx.phase2Cap = 60000;
    const firstG1 = (p1) => {
      considerG1(p1);
      if (ctx.best) ctx.stop = true;
    };
    for (let d1 = p1lb; d1 <= 12 && !ctx.best && !ctx.aborted; d1++) {
      dfs1(t0, f0, s0, cp0, uo0, 0, d1, -1, -1, -1, path, ctx, firstG1);
    }
    if (!ctx.best) return { best: null, completed: false, nodes: ctx.nodes, p2Nodes: ctx.p2Nodes || 0, g1Entries: ctx.g1Entries || 0 };
    ctx.phase2Incomplete = false;
  }
  // enumeration by phase-1 depth
  ctx.stop = false;
  ctx.phase2Cap = 300000;
  for (let d1 = p1lb; d1 <= Math.min(CONFIG.maxD1, ctx.bestLen - 1) && !ctx.aborted; d1++) {
    dfs1(t0, f0, s0, cp0, uo0, 0, d1, -1, -1, -1, path, ctx, considerG1);
    if (ctx.bestLen <= 14) break;
  }
  const proven = !ctx.aborted && !ctx.phase2Incomplete && CONFIG.maxD1 >= ctx.bestLen - 1;
  return { best: ctx.best, completed: proven, nodes: ctx.nodes, p2Nodes: ctx.p2Nodes || 0, g1Entries: ctx.g1Entries || 0 };
}

// ---------------------------------------------------------------- variants
function invertSequence(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    const p = m % 3;
    out.push(faceOf(m) * 3 + (p === 1 ? 1 : 2 - p));
  }
  return out;
}

// Whole-cube rotations used to conjugate the cube state onto another axis:
// solving the conjugated state with the UD two-phase search amounts to a
// two-phase decomposition around the RL or FB axis subgroup, which often
// yields shorter totals. A solution for the conjugated state maps back by
// relabeling each move's face through the inverse rotation.
function rotationCubie(rot) {
  const col = new Array(54);
  for (let i = 0; i < 54; i++) {
    const p2 = rot(faceletPos[i]);
    const n2 = rot(faceletNormal[i]);
    col[faceletIndex.get(p2.join(',') + '|' + n2.join(','))] = SOLVED_COLORS[i];
  }
  return parseCube(col);
}
function axisVariant(name, rot, rotInv) {
  const r = rotationCubie(rot);
  const rInv = inverseCubie(r);
  const faceBack = NORMALS.map((n) => faceOfNormal(rotInv(n)));
  return {
    name,
    transform: (cub) => multiply(multiply(rInv, cub), r),
    mapBack: (moves) => moves.map((m) => faceBack[faceOf(m)] * 3 + (m % 3)),
  };
}
const rotZ90 = (v) => [-v[1], v[0], v[2]];
const rotZ90Inv = (v) => [v[1], -v[0], v[2]];
const rotX90 = (v) => [v[0], -v[2], v[1]];
const rotX90Inv = (v) => [v[0], v[2], -v[1]];

const RL_VARIANT = axisVariant('rl', rotZ90, rotZ90Inv);
const FB_VARIANT = axisVariant('fb', rotX90, rotX90Inv);

const VARIANTS = [
  { name: 'ud', transform: (cub) => cub, mapBack: (moves) => moves },
  { name: 'ud-inverse', transform: (cub) => inverseCubie(cub), mapBack: invertSequence },
  RL_VARIANT,
  {
    name: 'rl-inverse',
    transform: (cub) => inverseCubie(RL_VARIANT.transform(cub)),
    mapBack: (moves) => RL_VARIANT.mapBack(invertSequence(moves)),
  },
  FB_VARIANT,
  {
    name: 'fb-inverse',
    transform: (cub) => inverseCubie(FB_VARIANT.transform(cub)),
    mapBack: (moves) => FB_VARIANT.mapBack(invertSequence(moves)),
  },
];

// Deterministic per-variant node budgets, applied in rounds. A variant whose
// enumeration completes is exhausted and skipped in later rounds.
const ROUNDS = [60000, 300000, 1500000, 8000000, 40000000];

function solveCube(cub) {
  initTables();
  const col = colorsFromCubie(cub);
  let best = null;
  let bestLen = Infinity;
  const exhausted = new Set();
  for (const budget of ROUNDS) {
    for (const variant of VARIANTS.slice(0, CONFIG.maxVariants)) {
      if (exhausted.has(variant.name)) continue;
      const vcub = variant.transform(cub);
      const res = solveTwoPhase(vcub, budget, bestLen);
      if (res.completed) exhausted.add(variant.name);
      if (res.best) {
        const mapped = reduceMoves(variant.mapBack(res.best));
        if (mapped.length < bestLen && isSolvedColors(applyMovesToColors(col, mapped))) {
          best = mapped;
          bestLen = mapped.length;
        }
      }
      if (bestLen <= 14) return best;
    }
  }
  return best;
}

// Solve a whole set: rounds of node budgets, cubes with the longest current
// solutions first in each round so extra search goes where it can still pay.
function solveAll(cubs, poolOverride) {
  initTables();
  const variants = VARIANTS.slice(0, CONFIG.maxVariants);
  const states = cubs.map((cub) => ({
    cub,
    col: colorsFromCubie(cub),
    best: null,
    bestLen: Infinity,
    exhausted: new Set(),
    variantBest: new Map(),
    improved: new Set(),
  }));
  const runVariant = (st, variant, budget, order = 0) => {
    if (budget <= 0 || st.exhausted.has(variant.name) || st.bestLen <= 14) return 0;
    const before = st.bestLen;
    const vcub = variant.transform(st.cub);
    const res = solveTwoPhase(vcub, budget, st.bestLen, order);
    if (res.completed) st.exhausted.add(variant.name);
    if (res.best) {
      const mapped = reduceMoves(variant.mapBack(res.best));
      if (isSolvedColors(applyMovesToColors(st.col, mapped))) {
        const prev = st.variantBest.get(variant.name);
        if (prev === undefined || mapped.length < prev) st.variantBest.set(variant.name, mapped.length);
        if (mapped.length < st.bestLen) {
          st.best = mapped;
          st.bestLen = mapped.length;
        }
      }
    }
    if (st.bestLen < before) st.improved.add(variant.name);
    return res.nodes;
  };
  const weightOf = (st) => (st.bestLen <= 14 ? 0 : Math.pow(Math.max(1, st.bestLen - 14), CONFIG.allocPow || 1));
  // pass 1: incumbents for every cube/variant
  let pool = poolOverride || CONFIG.poolNodes;
  for (const st of states) {
    for (const variant of variants) pool -= runVariant(st, variant, 120000);
  }
  // reserve part of the pool for move-order diversity passes: the same
  // enumeration with a different move order reaches different phase-1
  // entries first, which often finds shorter totals under a node budget
  const reserve = 0;
  // allocation passes: share the pool across cubes by headroom
  // (bestLen - 14) and across each cube's live variants, most promising
  // variant first; later passes reallocate what exhausted variants freed
  for (let pass = 0; pass < 4 && pool > reserve + 1000000; pass++) {
    const weights = states.map(weightOf);
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    if (totalWeight === 0) break;
    const passPool = pool - reserve;
    const order = states.map((s, i) => i).sort((a, b) => weights[b] - weights[a] || a - b);
    let spentThisPass = 0;
    for (const idx of order) {
      const st = states[idx];
      if (weights[idx] === 0) continue;
      const live = variants.filter((v) => !st.exhausted.has(v.name));
      if (live.length === 0) continue;
      live.sort((a, b) => (st.variantBest.get(a.name) ?? 99) - (st.variantBest.get(b.name) ?? 99));
      const cubePool = Math.floor((passPool * weights[idx]) / totalWeight);
      const perVariant = Math.floor(cubePool / live.length);
      for (let vi = 0; vi < live.length; vi++) {
        const used = runVariant(st, live[vi], perVariant, 0);
        spentThisPass += used;
        pool -= used;
      }
    }
    if (spentThisPass === 0) break;
  }
  // diversity passes over the reserved pool
  for (const order of [1, 2, 3]) {
    if (pool <= 1000000) break;
    const weights = states.map(weightOf);
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    if (totalWeight === 0) break;
    const passPool = Math.floor(pool / (4 - order));
    const orderIdx = states.map((s, i) => i).sort((a, b) => weights[b] - weights[a] || a - b);
    for (const idx of orderIdx) {
      const st = states[idx];
      if (weights[idx] === 0) continue;
      const live = variants.filter((v) => !st.exhausted.has(v.name));
      if (live.length === 0) continue;
      const cubePool = Math.floor((passPool * weights[idx]) / totalWeight);
      const perVariant = Math.floor(cubePool / live.length);
      for (const variant of live) {
        pool -= runVariant(st, variant, perVariant, order);
      }
    }
  }
  return states.map((s) => s.best);
}

// ---------------------------------------------------------------------- io
function extractCubeString(text) {
  const cleaned = text.replace(/[^URFDLB]/g, '');
  return cleaned.length >= 54 ? cleaned.slice(0, 54) : null;
}

function main() {
  initTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const instances = [];
  let entries = [];
  try {
    entries = fs.readdirSync(inputDir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  for (const name of dirs) {
    const dir = path.join(inputDir, name);
    let file = null;
    const cubeTxt = path.join(dir, 'cube.txt');
    if (fs.existsSync(cubeTxt)) {
      file = cubeTxt;
    } else {
      const files = fs.readdirSync(dir).sort();
      for (const fn of files) {
        const text = fs.readFileSync(path.join(dir, fn), 'utf8');
        if (extractCubeString(text)) {
          file = path.join(dir, fn);
          break;
        }
      }
    }
    if (file) instances.push({ name, file });
  }
  if (instances.length === 0 && fs.existsSync(path.join(inputDir, 'cube.txt'))) {
    instances.push({ name: null, file: path.join(inputDir, 'cube.txt') });
  }

  const cubs = [];
  const metas = [];
  for (const inst of instances) {
    let cub = null;
    let solvedAlready = false;
    try {
      const text = fs.readFileSync(inst.file, 'utf8');
      const cubeStr = extractCubeString(text);
      if (cubeStr) {
        cub = parseCube(cubeStr.split(''));
        solvedAlready = isSolvedColors(cubeStr.split(''));
      }
    } catch {
      cub = null;
    }
    cubs.push(cub);
    metas.push({ inst, solvedAlready });
  }
  const validIdx = cubs.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
  let solutions = [];
  try {
    solutions = solveAll(validIdx.map((i) => cubs[i]));
  } catch {
    solutions = validIdx.map(() => null);
  }
  const solByIdx = new Map();
  validIdx.forEach((idx, k) => solByIdx.set(idx, solutions[k]));

  metas.forEach(({ inst, solvedAlready }, i) => {
    let answer = 'U';
    const sol = solByIdx.get(i);
    if (sol) answer = sol.map(moveName).join(' ');
    else if (solvedAlready) answer = '';
    const outDir = inst.name ? path.join(outputDir, inst.name) : outputDir;
    fs.mkdirSync(outDir, { recursive: true });
    try {
      fs.chmodSync(outputDir, 0o755);
      fs.chmodSync(outDir, 0o755);
    } catch {}
    const outFile = path.join(outDir, 'solution.txt');
    fs.writeFileSync(outFile, answer === '' ? '' : answer + '\n');
    try {
      fs.chmodSync(outFile, 0o644);
    } catch {}
  });
}

const isMain = process.argv[1] && process.argv[1].endsWith('main.ts');
if (isMain) main();

export {
  initTables,
  parseCube,
  colorsFromCubie,
  applyMovesToColors,
  applyMovesToCubie,
  isSolvedColors,
  SOLVED_COLORS,
  solveCube,
  solveAll,
  solveTwoPhase,
  solveOptimalIDA,
  cubeHeuristic,
  VARIANTS,
  moveName,
  multiply,
  inverseCubie,
  identityCubie,
  moveCubie,
};
