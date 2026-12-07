// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 6 December 2026".
//
// My own implementation of Herbert Kociemba's two-phase algorithm, written from scratch for this
// bounty: a cubie model, Kociemba coordinates with move and pruning tables built at start-up, an
// iterative-deepening two-phase search, run in three orientations of the cube and on the inverse
// of each (six searches sharing one node pool), keeping the shortest solution found. Phase 1 is
// pruned by three exact tables: slice with twist, slice with flip, and — near the pruning
// boundary, where its lookup pays — twist with flip, the exact joint orientation distance.
//
// Deterministic by construction: the search is cut off by counted nodes, never by the clock; it
// reads no clock, no environment variable (besides the kit's MAKEFUN_INPUT_DIR /
// MAKEFUN_OUTPUT_DIR overrides, which the starter uses for local runs), and no file outside the
// repository, /input and /output. Two runs on the same set write the same bytes.
//
// Input:  /input/<id>/cube.txt  (54-letter facelet string, Kociemba order, faces U R F D L B)
// Output: /output/<id>/solution.txt (moves separated by spaces, half-turn metric)

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model

const FACES = 'URFDLB';

// The six face turns as cubie permutations and orientation deltas. A turn is a quarter turn
// clockwise as seen looking at the face. (These six tables are the definition of the moves the
// checker replays, shared by the kit's cube model.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Facelet indices (0-based) of each corner / edge position, in Kociemba order.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** A cube in cubie form: cp/co (8 corners), ep/eo (12 edges). */
class Cube {
  constructor() {
    this.cp = new Int8Array([0, 1, 2, 3, 4, 5, 6, 7]);
    this.co = new Int8Array(8);
    this.ep = new Int8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    this.eo = new Int8Array(12);
  }
  clone() {
    const c = new Cube();
    c.cp.set(this.cp); c.co.set(this.co); c.ep.set(this.ep); c.eo.set(this.eo);
    return c;
  }
  /** this = this * m (corners), m a BASIC turn. */
  cornerMultiply(m) {
    const cp = this.cp, co = this.co, mp = m.cp, mo = m.co;
    const ncp = new Int8Array(8), nco = new Int8Array(8);
    for (let to = 0; to < 8; to++) {
      const from = mp[to];
      ncp[to] = cp[from];
      nco[to] = (co[from] + mo[to]) % 3;
    }
    this.cp = ncp; this.co = nco;
    return this;
  }
  /** this = this * m (edges), m a BASIC turn. */
  edgeMultiply(m) {
    const ep = this.ep, eo = this.eo, mp = m.ep, mo = m.eo;
    const nep = new Int8Array(12), neo = new Int8Array(12);
    for (let to = 0; to < 12; to++) {
      const from = mp[to];
      nep[to] = ep[from];
      neo[to] = (eo[from] + mo[to]) % 2;
    }
    this.ep = nep; this.eo = neo;
    return this;
  }
  /** One quarter turn of face f (0..5). */
  quarter(f) {
    return this.cornerMultiply(BASIC[f]).edgeMultiply(BASIC[f]);
  }
  /** Move m = face*3 + power (0 quarter, 1 half, 2 counter-quarter). */
  turn(m) {
    const f = (m / 3) | 0;
    const n = (m % 3) + 1;
    for (let k = 0; k < n; k++) this.quarter(f);
    return this;
  }
  apply(moves) {
    for (const m of moves) this.turn(m);
    return this;
  }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  /** The inverse cube (as a state): applying it undoes this cube. */
  inverse() {
    const c = new Cube();
    for (let i = 0; i < 8; i++) {
      c.cp[this.cp[i]] = i;
      c.co[this.cp[i]] = (3 - this.co[i]) % 3;
    }
    for (let i = 0; i < 12; i++) {
      c.ep[this.ep[i]] = i;
      c.eo[this.ep[i]] = this.eo[i];
    }
    return c;
  }
  /** The facelet string (Kociemba order) of this state, or null when it names no cube.
   *  `cc` / `ec` are the corner / edge colour tables of the frame the state is written in. */
  toFacelets(cc = CORNER_COLOR, ec = EDGE_COLOR, centers = FACES) {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = centers[i];
    for (let i = 0; i < 8; i++) {
      if (this.cp[i] < 0) return null;
      for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = cc[this.cp[i]][n];
    }
    for (let i = 0; i < 12; i++) {
      if (this.ep[i] < 0) return null;
      for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = ec[this.ep[i]][n];
    }
    return out.join('');
  }
}

/**
 * Parse a facelet string into a Cube. The frame's face colours are the colours on its centres,
 * so the string may name a cube in any orientation of the whole cube (its centres need not be
 * U R F D L B): the cubie colours and the U/D reference for orientations are read off the
 * centres themselves. Returns null when the string names no cube.
 */
function parseFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let i = 0; i < 54; i++) if (FACES.indexOf(s[i]) < 0) return null;
  const centre = [s[4], s[13], s[22], s[31], s[40], s[49]];
  const relabel = (ch) => centre[FACES.indexOf(ch)];
  // The cubie colour tables in this frame: corner URF is the cubie with the colours of the
  // frame's U, R and F centres, and so on.
  const cc = CORNER_COLOR.map((c) => [...c].map(relabel).join(''));
  const ec = EDGE_COLOR.map((c) => [...c].map(relabel).join(''));
  const refU = centre[0], refD = centre[3];
  const c = new Cube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== refU && s[CORNER_FACELET[i][ori]] !== refD) ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = cc.findIndex((x) => x[0] === s[CORNER_FACELET[i][ori]] && x[1] === col1 && x[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = ec.findIndex((x) => x[0] === a && x[1] === b);
    let o = 0;
    if (j < 0) {
      j = ec.findIndex((x) => x[0] === b && x[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  // Round-trip: the parsed state must reproduce the string exactly (in its own frame).
  if (c.toFacelets(cc, ec, centre.join('')) !== s) return null;
  return c;
}

/**
 * The facelet string of the whole cube rotated: rotated[i] is the sticker that the rotation
 * moves to position i. `perm` is that rotation's position permutation, computed from the
 * facelets' 3D positions (see the axes below).
 */
function rotateFacelets(s, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = s[perm[i]];
  return out.join('');
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const inverseMove = (m) => (m % 3 === 1 ? m : m + (m % 3 === 0 ? 2 : -2));

// ---------------------------------------------------------------- coordinates

const cnk = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) s = (s * i) / j;
  return s;
};
const fact = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const rotLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

/**
 * The index of a permutation coordinate: which positions the cubies `start..end` occupy (the
 * combination part) and in which order (the Lehmer part). `fromEnd` reads the positions from the
 * far end, which is how the slice-edge coordinates count. Written from the standard definition.
 */
function permGet(perm, start, end, fromEnd) {
  const maxOur = end - start;
  const maxAll = perm.length - 1;
  const maxB = fact(maxOur + 1);
  const our = new Int8Array(maxOur + 1).fill(-1);
  let a = 0, x = 0;
  if (fromEnd) {
    for (let j = maxAll; j >= 0; j--) {
      const v = perm[j];
      if (start <= v && v <= end) {
        a += cnk(maxAll - j, x + 1);
        our[maxOur - x] = v;
        x++;
      }
    }
  } else {
    for (let j = 0; j <= maxAll; j++) {
      const v = perm[j];
      if (start <= v && v <= end) {
        a += cnk(j, x + 1);
        our[x] = v;
        x++;
      }
    }
  }
  let b = 0;
  for (let j = maxOur; j >= 0; j--) {
    let k = 0;
    while (our[j] !== start + j) {
      rotLeft(our, 0, j);
      k++;
    }
    b = (j + 1) * b + k;
  }
  return a * maxB + b;
}

function permSet(perm, start, end, fromEnd, index) {
  const maxOur = end - start;
  const maxAll = perm.length - 1;
  const maxB = fact(maxOur + 1);
  const our = new Int8Array(maxOur + 1);
  for (let i = 0; i <= maxOur; i++) our[i] = i + start;
  let b = index % maxB;
  let a = (index / maxB) | 0;
  for (let i = 0; i <= maxAll; i++) perm[i] = -1;
  for (let j = 1; j <= maxOur; j++) {
    let k = b % (j + 1);
    b = (b / (j + 1)) | 0;
    while (k > 0) {
      rotRight(our, 0, j);
      k--;
    }
  }
  let x = maxOur;
  if (fromEnd) {
    for (let j = 0; j <= maxAll; j++) {
      const c = cnk(maxAll - j, x + 1);
      if (a - c >= 0) {
        perm[j] = our[maxOur - x];
        a -= c;
        x--;
      }
    }
  } else {
    for (let j = maxAll; j >= 0; j--) {
      const c = cnk(j, x + 1);
      if (a - c >= 0) {
        perm[j] = our[x];
        a -= c;
        x--;
      }
    }
  }
}

const twistGet = (c) => {
  let v = 0;
  for (let i = 0; i <= 6; i++) v = 3 * v + c.co[i];
  return v;
};
const twistSet = (c, v) => {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    const o = v % 3;
    v = (v / 3) | 0;
    c.co[i] = o;
    parity += o;
  }
  c.co[7] = (3 - (parity % 3)) % 3;
};
const flipGet = (c) => {
  let v = 0;
  for (let i = 0; i <= 10; i++) v = 2 * v + c.eo[i];
  return v;
};
const flipSet = (c, v) => {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    const o = v % 2;
    v = (v / 2) | 0;
    c.eo[i] = o;
    parity += o;
  }
  c.eo[11] = (2 - (parity % 2)) % 2;
};

// Coordinate kinds and their sizes.
const COORDS = {
  twist: { size: 2187, corners: true, get: (c) => twistGet(c), set: (c, i) => twistSet(c, i) },
  flip: { size: 2048, corners: false, get: (c) => flipGet(c), set: (c, i) => flipSet(c, i) },
  FRtoBR: { size: 11880, corners: false, get: (c) => permGet(c.ep, 8, 11, true), set: (c, i) => permSet(c.ep, 8, 11, true, i) },
  URFtoDLF: { size: 20160, corners: true, get: (c) => permGet(c.cp, 0, 5, false), set: (c, i) => permSet(c.cp, 0, 5, false, i) },
  URtoDF: { size: 20160, corners: false, get: (c) => permGet(c.ep, 0, 5, false), set: (c, i) => permSet(c.ep, 0, 5, false, i) },
  URtoUL: { size: 1320, corners: false, get: (c) => permGet(c.ep, 0, 2, false), set: (c, i) => permSet(c.ep, 0, 2, false, i) },
  UBtoDF: { size: 1320, corners: false, get: (c) => permGet(c.ep, 3, 5, false), set: (c, i) => permSet(c.ep, 3, 5, false, i) },
};

const cornerParity = (c) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_SLICE2 = 24;
const N_URFtoDLF = 20160, N_URtoDF = 20160;

/** Phase 2's moves: U U2 U' R2 F2 D D2 D' L2 B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/** Moves allowed after a move of face `last` (6 = start): no face twice running, and opposite
 *  faces only in the order U D, R L, F B, so no sequence is tried twice. */
function nextMoves(last, phase2) {
  const out = [];
  const faces = phase2 ? MOVES2 : [...Array(18).keys()];
  for (const m of faces) {
    const f = (m / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) out.push(m);
  }
  return out;
}
const NEXT1 = Array.from({ length: 7 }, (_, l) => nextMoves(l, false));
const NEXT2 = Array.from({ length: 7 }, (_, l) => nextMoves(l, true));

/** A quarter turn flips the corner parity; a half turn does not. */
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

/** Move table of one coordinate: table[i*18 + m] is the coordinate after move m. */
function moveTable(kind) {
  const { size, corners, get, set } = COORDS[kind];
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    // Start from the solved cube, set only this coordinate.
    cube.cp.set([0, 1, 2, 3, 4, 5, 6, 7]); cube.co.fill(0);
    cube.ep.set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); cube.eo.fill(0);
    set(cube, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        if (corners) cube.cornerMultiply(BASIC[f]); else cube.edgeMultiply(BASIC[f]);
        table[i * 18 + f * 3 + p] = get(cube);
      }
      if (corners) cube.cornerMultiply(BASIC[f]); else cube.edgeMultiply(BASIC[f]);
    }
  }
  return table;
}

/** Breadth-first pruning table: table[i] is the least moves from i to 0. */
function pruningTable(size, moves, trans) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = trans(i, moves[k]);
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return table;
}

/** The phase-1 orientation table: the exact distance to solve both orientations together,
 *  indexed twist * N_FLIP + flip (N_FLIP is 2048, so the split is a shift and a mask).
 *  A dedicated breadth-first search: the generic pruningTable would redo the index split
 *  for every one of the 80 million transitions. */
function twistFlipTable(twistMove, flipMove) {
  const table = new Uint8Array(N_TWIST * N_FLIP).fill(255);
  table[0] = 0;
  const queue = new Int32Array(N_TWIST * N_FLIP);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    const tRow = (i >> 11) * 18;
    const fRow = (i & 2047) * 18;
    for (let m = 0; m < 18; m++) {
      const j = twistMove[tRow + m] * N_FLIP + flipMove[fRow + m];
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return table;
}

/** Build every table once. */
function buildTables() {
  const T = {};
  T.twist = moveTable('twist');
  T.flip = moveTable('flip');
  T.FRtoBR = moveTable('FRtoBR');
  T.URFtoDLF = moveTable('URFtoDLF');
  T.URtoDF = moveTable('URtoDF');
  T.URtoUL = moveTable('URtoUL');
  T.UBtoDF = moveTable('UBtoDF');
  // merge[x][y]: the URtoDF coordinate of the cube whose URtoUL part is x and UBtoDF part is y.
  // After phase 1 the two parts are below 336 (the UD edges sit in the 8 UD positions).
  T.merge = new Int32Array(336 * 336);
  const a = new Cube(), b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      a.cp.set([0, 1, 2, 3, 4, 5, 6, 7]); a.co.fill(0);
      a.ep.set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); a.eo.fill(0);
      b.cp.set([0, 1, 2, 3, 4, 5, 6, 7]); b.co.fill(0);
      b.ep.set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); b.eo.fill(0);
      COORDS.URtoUL.set(a, x);
      COORDS.UBtoDF.set(b, y);
      let ok = true;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { ok = false; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = ok ? COORDS.URtoDF.get(b) : -1;
    }
  }
  const all18 = [...Array(18).keys()];
  T.sliceTwist = pruningTable(N_SLICE * N_TWIST, all18, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE * N_FLIP, all18, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.twistFlip = twistFlipTable(T.twist, T.flip);
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  return T;
}

// ---------------------------------------------------------------- the search

/**
 * Two-phase search for one cube: phase 1 (all 18 moves) to the subgroup <U, D, R2, F2, L2, B2>,
 * then phase 2 inside it. Iterative deepening on the phase-1 depth; for every phase-1 endpoint
 * phase 2 runs from its lower bound up while the total stays below the best length found. The
 * search stops when `nodeLimit` nodes are spent, so its result depends only on the node count,
 * never on the clock. Returns { moves, nodes } with moves null when nothing fit maxLength.
 */
function solveCube(T, cube, { maxLength = 22, nodeLimit = 1000000, leafCap = 100000 } = {}) {
  const flip0 = flipGet(cube);
  const twist0 = twistGet(cube);
  const frtobr0 = permGet(cube.ep, 8, 11, true);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = permGet(cube.cp, 0, 5, false);
  const urtoul0 = permGet(cube.ep, 0, 2, false);
  const ubtodf0 = permGet(cube.ep, 3, 5, false);

  // Table references hoisted into locals: the recursive search below reads them at every
  // node, and local variables are faster to reach than properties of T.
  const tFlip = T.flip, tTwist = T.twist, tFR = T.FRtoBR;
  const tURF = T.URFtoDLF, tURDF = T.URtoDF, tURUL = T.URtoUL, tUBDF = T.UBtoDF;
  const tMerge = T.merge;
  const pSliceFlip = T.sliceFlip, pSliceTwist = T.sliceTwist;
  const pTwistFlip = T.twistFlip;
  const pURDF = T.sliceURtoDFParity, pURF = T.sliceURFtoDLFParity;

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;
  let leafStart = 0;
  let leafAbort = false;

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodeLimit) {
      stop = true;
      return false;
    }
    if (spent - leafStart > leafCap) {
      leafAbort = true;
      return false;
    }
    const a = pURDF[(N_SLICE2 * urtodf + frtobr) * 2 + parity];
    if (togo === 0) return a === 0 && pURF[(N_SLICE2 * urftodlf + frtobr) * 2 + parity] === 0;
    const b = pURF[(N_SLICE2 * urftodlf + frtobr) * 2 + parity];
    if ((a > b ? a : b) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, tURDF[urtodf * 18 + m], tURF[urftodlf * 18 + m], tFR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop || leafAbort) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = tURF[urftodlf * 18 + m];
      frtobr = tFR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = tURUL[urtoul * 18 + m];
      ubtodf = tUBDF[ubtodf * 18 + m];
    }
    const urtodf = tMerge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const a = pURDF[(N_SLICE2 * urtodf + frtobr) * 2 + parity];
    const b = pURF[(N_SLICE2 * urftodlf + frtobr) * 2 + parity];
    const d2min = a > b ? a : b;
    leafStart = spent;
    leafAbort = false;
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop || leafAbort) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodeLimit) {
      stop = true;
      return;
    }
    const a = pSliceFlip[N_SLICE * flip + slice];
    const b = pSliceTwist[N_SLICE * twist + slice];
    let h = a > b ? a : b;
    if (togo === 0) {
      if (h === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (h > togo) return;
    // Near the pruning boundary, the joint orientation table can still cut this subtree;
    // far from the boundary its lookup is not worth the cache miss.
    if (h >= togo - 1) {
      const c = pTwistFlip[twist * N_FLIP + flip];
      if (c > h) h = c;
      if (h > togo) return;
    }
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, tFlip[flip * 18 + m], tTwist[twist * 18 + m], (tFR[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodeLimit) };
}

// ---------------------------------------------------------------- driver

// The three orientations the search runs in. `perm` rotates the whole cube (a position
// permutation of the 54 facelets, computed from their 3D positions); `rhoInv` translates a
// solution move on a face of the rotated cube back to the cube as given (new face -> old face).
// UD is the cube as given; FB puts the F/B pair on the U/D axis (90 degrees about the R axis);
// LR puts the L/R pair there (90 degrees about the F axis).
const AXES = [
  { name: 'UD', perm: null, rhoInv: [0, 1, 2, 3, 4, 5] },
  { name: 'FB', perm: [53, 52, 51, 50, 49, 48, 47, 46, 45, 11, 14, 17, 10, 13, 16, 9, 12, 15, 0, 1, 2, 3, 4, 5, 6, 7, 8, 18, 19, 20, 21, 22, 23, 24, 25, 26, 42, 39, 36, 43, 40, 37, 44, 41, 38, 35, 34, 33, 32, 31, 30, 29, 28, 27], rhoInv: [5, 1, 0, 2, 4, 3] },
  { name: 'LR', perm: [42, 39, 36, 43, 40, 37, 44, 41, 38, 6, 3, 0, 7, 4, 1, 8, 5, 2, 24, 21, 18, 25, 22, 19, 26, 23, 20, 15, 12, 9, 16, 13, 10, 17, 14, 11, 33, 30, 27, 34, 31, 28, 35, 32, 29, 47, 50, 53, 46, 49, 52, 45, 48, 51], rhoInv: [4, 0, 2, 1, 3, 5] },
];

// Node budget per cube, shared by the six searches (three orientations and their inverses);
// a search that finishes early leaves its nodes to the ones after it. Tuned so a set of 10
// runs in about half of the 60 s wall on one CPU, with the joint orientation table keeping
// the phase-1 trees small enough that the budget is rarely the binding constraint.
const NODES_PER_CUBE = 40000000;
const MAX_LENGTH = 22;

/** Translate a solution found in the renamed frame back to the cube as given. */
function translateBack(moves, rhoInv) {
  return moves.map((m) => rhoInv[(m / 3) | 0] * 3 + (m % 3));
}

/** Solve one cube: try every orientation and the inverse cube, keep the shortest solution.
 *  The shares draw from one node pool (a share that ends early leaves its nodes to the next),
 *  and each share only looks for a solution shorter than the best so far, so the work focuses
 *  where it can still help. Once 14 moves are reached the instance is at full marks (par is at
 *  least 14) and the search stops. */
function solveOne(T, facelets, nodeBudget) {
  const shares = [];
  for (const ax of AXES) {
    const rotated = ax.perm === null ? facelets : rotateFacelets(facelets, ax.perm);
    const cube = parseFacelets(rotated);
    if (cube === null) continue;
    shares.push({ cube, back: (moves) => translateBack(moves, ax.rhoInv) });
    shares.push({
      cube: cube.inverse(),
      back: (moves) => translateBack(moves.slice().reverse().map(inverseMove), ax.rhoInv),
    });
  }
  let best = null;
  let remaining = nodeBudget;
  for (let si = 0; si < shares.length; si++) {
    if (best !== null && best.length <= 14) break;
    // Water-filling: each share may spend an equal slice of what is left, so nodes a
    // share does not use flow to the shares after it instead of going to waste.
    const limit = Math.min(remaining, Math.max(50000, Math.ceil(remaining / (shares.length - si))));
    if (limit <= 0) break;
    const maxLen = best === null ? MAX_LENGTH : best.length - 1;
    const { moves, nodes } = solveCube(T, shares[si].cube, { maxLength: maxLen, nodeLimit: limit });
    remaining -= nodes;
    if (moves !== null) {
      const back = shares[si].back(moves);
      if (best === null || back.length < best.length) best = back;
    }
  }
  return { moves: best, nodes: nodeBudget - remaining };
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const T = buildTables();
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const { moves } = solveOne(T, facelets, NODES_PER_CUBE);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
  }
}

main();
