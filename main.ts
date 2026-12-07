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

function permRank(arr) {
  const n = arr.length;
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) smaller++;
    rank += smaller * FACT[n - 1 - i];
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
let p1TwistSlice, p1FlipSlice, p2CornerSlice, p2EdgeSlice;
let tablesReady = false;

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
  p2CornerSlice = bfsPair(40320, 24, cornerMove, slicePermMove, 10, 0, 0);
  p2EdgeSlice = bfsPair(40320, 24, edgeMove, slicePermMove, 10, 0, 0);
  tablesReady = true;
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
function canUse(m, prevFace, prevAxis, prevPrevAxis) {
  const f = faceOf(m);
  if (f === prevFace) return false;
  const ax = axisOfFace(f);
  if (ax === prevAxis) {
    if (ax === prevPrevAxis) return false;
    if (f < prevFace) return false; // canonical order within an axis
  }
  return true;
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

const phase2Cache = new Map(); // key -> {optimal, moves} or {lb}

function dfs2(c, e, sp, depth, bound, prevFace, prevAxis, prevPrevAxis, path, ctx) {
  if (ctx.aborted) return false;
  ctx.nodes++;
  if (ctx.nodes > ctx.budget) {
    ctx.aborted = true;
    return false;
  }
  const d1 = p2CornerSlice[c * 24 + sp];
  const d2 = p2EdgeSlice[e * 24 + sp];
  const d = d1 > d2 ? d1 : d2;
  if (d === 0) return true;
  if (d > bound - depth) return false;
  if (depth === bound) return false;
  const cBase = c * 10;
  const eBase = e * 10;
  const sBase = sp * 10;
  for (let i = 0; i < 10; i++) {
    const m = P2_MOVES[i];
    if (!canUse(m, prevFace, prevAxis, prevPrevAxis)) continue;
    path[depth] = m;
    if (dfs2(cornerMove[cBase + i], edgeMove[eBase + i], slicePermMove[sBase + i], depth + 1, bound, faceOf(m), axisOfFace(faceOf(m)), prevAxis, path, ctx)) {
      return true;
    }
    if (ctx.aborted) return false;
  }
  return false;
}

// optimal phase 2 solution with length <= limit, or null
function solvePhase2(c, e, sp, limit, ctx) {
  const key = (c * 40320 + e) * 24 + sp;
  const cached = phase2Cache.get(key);
  if (cached) {
    if (cached.optimal !== undefined) {
      return cached.optimal <= limit ? cached.moves : null;
    }
    if (cached.lb > limit) return null;
  }
  const d1 = p2CornerSlice[c * 24 + sp];
  const d2 = p2EdgeSlice[e * 24 + sp];
  const lb = Math.max(d1, d2, cached && cached.lb ? cached.lb : 0);
  const path = new Array(24);
  for (let bound = lb; bound <= limit; bound++) {
    if (dfs2(c, e, sp, 0, bound, -1, -1, -1, path, ctx)) {
      // path length: find actual length (dfs2 stops at solved state)
      let len = bound;
      // verify by replaying coordinates to find the true length
      let cc = c, ee = e, ss = sp;
      len = 0;
      while (!(cc === 0 && ee === 0 && ss === 0)) {
        const m = path[len];
        const i = P2_MOVES.indexOf(m);
        cc = cornerMove[cc * 10 + i];
        ee = edgeMove[ee * 10 + i];
        ss = slicePermMove[ss * 10 + i];
        len++;
      }
      const moves = path.slice(0, len);
      phase2Cache.set(key, { optimal: len, moves });
      return moves;
    }
    if (ctx.aborted) return null;
  }
  phase2Cache.set(key, { lb: limit + 1 });
  return null;
}

function dfs1(t, f, s, depth, bound, prevFace, prevAxis, prevPrevAxis, path, ctx, onG1) {
  if (ctx.aborted || ctx.stop) return;
  ctx.nodes++;
  if (ctx.nodes > ctx.budget) {
    ctx.aborted = true;
    return;
  }
  const d1 = p1TwistSlice[t * 495 + s];
  const d2 = p1FlipSlice[f * 495 + s];
  const d = d1 > d2 ? d1 : d2;
  if (d > bound - depth) return;
  if (depth === bound) {
    if (t === 0 && f === 0 && s === SLICE_GOAL) onG1(path.slice(0, depth));
    return;
  }
  const tBase = t * 18;
  const fBase = f * 18;
  const sBase = s * 18;
  for (let m = 0; m < 18; m++) {
    if (!canUse(m, prevFace, prevAxis, prevPrevAxis)) continue;
    path[depth] = m;
    dfs1(twistMove[tBase + m], flipMove[fBase + m], sliceMove[sBase + m], depth + 1, bound, faceOf(m), axisOfFace(faceOf(m)), prevAxis, path, ctx, onG1);
    if (ctx.aborted || ctx.stop) return;
  }
}

// Solve one cubie state with the UD two-phase search. Returns move array.
// bound: only solutions shorter than bound are sought (Infinity = any).
function solveTwoPhase(cub, nodeBudget, bound) {
  const t0 = twistCoord(cub);
  const f0 = flipCoord(cub);
  const s0 = sliceCoord(cub);
  const p1lb = Math.max(p1TwistSlice[t0 * 495 + s0], p1FlipSlice[f0 * 495 + s0]);
  const ctx = { nodes: 0, budget: nodeBudget, aborted: false, stop: false, bestLen: bound, best: null };
  const path = new Array(24);

  const considerG1 = (p1) => {
    const g1 = applyMovesToCubie(cub, p1);
    const c = cornerPermCoord(g1);
    const e = edgePermCoord(g1);
    const sp = slicePermCoord(g1);
    const p2lb = Math.max(p2CornerSlice[c * 24 + sp], p2EdgeSlice[e * 24 + sp]);
    if (p1.length + p2lb >= ctx.bestLen) return;
    const limit = ctx.bestLen === Infinity ? 20 : ctx.bestLen - 1 - p1.length;
    const p2 = solvePhase2(c, e, sp, limit, ctx);
    if (p2) {
      const cand = reduceMoves(p1.concat(p2));
      if (cand.length < ctx.bestLen) {
        ctx.bestLen = cand.length;
        ctx.best = cand;
      }
    }
  };

  if (bound === Infinity) {
    // first solution: smallest phase-1 depth, optimal phase 2
    ctx.stop = false;
    const firstG1 = (p1) => {
      considerG1(p1);
      if (ctx.best) ctx.stop = true;
    };
    for (let d1 = p1lb; d1 <= 12 && !ctx.best && !ctx.aborted; d1++) {
      dfs1(t0, f0, s0, 0, d1, -1, -1, -1, path, ctx, firstG1);
    }
    if (!ctx.best) return null;
  }
  // improvement enumeration: every phase-1 entry that could beat bestLen
  ctx.stop = false;
  for (let d1 = p1lb; d1 <= ctx.bestLen - 1 && !ctx.aborted; d1++) {
    dfs1(t0, f0, s0, 0, d1, -1, -1, -1, path, ctx, considerG1);
    if (ctx.bestLen <= 14) break;
  }
  return ctx.best;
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

const VARIANTS = [
  {
    name: 'ud',
    transform: (cub) => cub,
    mapBack: (moves) => moves,
  },
  {
    name: 'ud-inverse',
    transform: (cub) => inverseCubie(cub),
    mapBack: (moves) => invertSequence(moves),
  },
];

const ROUNDS = [40000, 200000, 1000000, 5000000];

function solveCube(cub) {
  initTables();
  let best = null;
  let bestLen = Infinity;
  for (const budget of ROUNDS) {
    for (const variant of VARIANTS) {
      const vcub = variant.transform(cub);
      const sol = solveTwoPhase(vcub, budget, bestLen);
      if (sol) {
        const mapped = reduceMoves(variant.mapBack(sol));
        if (mapped.length < bestLen) {
          // verify against the facelet simulator before accepting
          const col = colorsFromCubie(cub);
          if (isSolvedColors(applyMovesToColors(col, mapped))) {
            best = mapped;
            bestLen = mapped.length;
          }
        }
      }
      if (bestLen <= 14) return best;
    }
  }
  return best;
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

  for (const inst of instances) {
    let answer = 'U';
    try {
      const text = fs.readFileSync(inst.file, 'utf8');
      const cubeStr = extractCubeString(text);
      if (cubeStr) {
        const cub = parseCube(cubeStr.split(''));
        const sol = solveCube(cub);
        if (sol) answer = sol.map(moveName).join(' ');
        else if (isSolvedColors(cubeStr.split(''))) answer = '';
      }
    } catch {
      answer = 'U';
    }
    const outDir = inst.name ? path.join(outputDir, inst.name) : outputDir;
    fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, 'solution.txt');
    fs.writeFileSync(outFile, answer === '' ? '' : answer + '\n');
    try {
      fs.chmodSync(outFile, 0o644);
    } catch {}
  }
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
  solveTwoPhase,
  moveName,
  multiply,
  inverseCubie,
  identityCubie,
  moveCubie,
};
