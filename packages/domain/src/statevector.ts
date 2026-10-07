// State-vector simulator. Amplitudes are two Float64Arrays (real, imaginary) of length 2^n. A gate is a 2x2 complex matrix applied
// to one target qubit, optionally under a control mask; SWAP-family gates act on the {|01>, |10>} pair of two qubits. The same three
// kernels exist in Rust/WASM (kernels/statevector) and are checked against these for parity.
import { arity, type Circuit, type Gate, type Op } from "./circuit.ts";
import type { Rng } from "./rng.ts";

/** [a, b; c, d] as re/im pairs: [ar, ai, br, bi, cr, ci, dr, di] */
export type Mat2 = Float64Array | number[];
export interface State { n: number; re: Float64Array; im: Float64Array }

export interface Kernel {
  /** apply m to `target` on every basis state whose bits in `controls` are all 1 */
  apply1(s: State, target: number, controls: number, m: Mat2): void;
  /** apply m to the pair (|a=0,b=1>, |a=1,b=0>) of qubits a, b (the SWAP family) */
  applyPair(s: State, a: number, b: number, m: Mat2): void;
}

export const tsKernel: Kernel = {
  apply1({ n, re, im }, t, controls, m) {
    const bit = 1 << t, N = 1 << n;
    const [ar, ai, br, bi, cr, ci, dr, di] = m;
    // same walk as the Rust kernel: only indices with the target bit clear
    for (let base = 0; base < N; base += bit << 1) for (let low = 0; low < bit; low++) {
      const i = base + low;
      if ((i & controls) !== controls) continue;
      const j = i | bit;
      const xr = re[i], xi = im[i], yr = re[j], yi = im[j];
      re[i] = ar * xr - ai * xi + br * yr - bi * yi; im[i] = ar * xi + ai * xr + br * yi + bi * yr;
      re[j] = cr * xr - ci * xi + dr * yr - di * yi; im[j] = cr * xi + ci * xr + dr * yi + di * yr;
    }
  },
  applyPair({ n, re, im }, a, b, m) {
    const ba = 1 << a, bb = 1 << b, N = 1 << n;
    const [ar, ai, br, bi, cr, ci, dr, di] = m;
    for (let i = 0; i < N; i++) {
      if (i & ba || !(i & bb)) continue; // i has a=0, b=1; j has a=1, b=0
      const j = (i | ba) & ~bb;
      const xr = re[i], xi = im[i], yr = re[j], yi = im[j];
      re[i] = ar * xr - ai * xi + br * yr - bi * yi; im[i] = ar * xi + ai * xr + br * yi + bi * yr;
      re[j] = cr * xr - ci * xi + dr * yr - di * yi; im[j] = cr * xi + ci * xr + dr * yi + di * yr;
    }
  },
};

const R2 = Math.SQRT1_2;
export function matrix(g: Gate, theta = 0): number[] {
  const c = Math.cos(theta / 2), s = Math.sin(theta / 2);
  switch (g) {
    case "H": return [R2, 0, R2, 0, R2, 0, -R2, 0];
    case "X": case "CNOT": case "CCX": return [0, 0, 1, 0, 1, 0, 0, 0];
    case "Y": return [0, 0, 0, -1, 0, 1, 0, 0];
    case "Z": case "CZ": return [1, 0, 0, 0, 0, 0, -1, 0];
    case "S": return [1, 0, 0, 0, 0, 0, 0, 1];
    case "Sdg": return [1, 0, 0, 0, 0, 0, 0, -1];
    case "T": return [1, 0, 0, 0, 0, 0, R2, R2];
    case "Tdg": return [1, 0, 0, 0, 0, 0, R2, -R2];
    case "RX": return [c, 0, 0, -s, 0, -s, c, 0];
    case "RY": return [c, 0, -s, 0, s, 0, c, 0];
    case "RZ": return [c, -s, 0, 0, 0, 0, c, s];
    case "SWAP": return [0, 0, 1, 0, 1, 0, 0, 0]; // on the {01, 10} pair
  }
}

// ---- complex helpers for the 2x2 fractional power ----
type C = [number, number];
const cmul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const csub = (a: C, b: C): C => [a[0] - b[0], a[1] - b[1]];
const cadd = (a: C, b: C): C => [a[0] + b[0], a[1] + b[1]];
const csqrt = ([x, y]: C): C => { const r = Math.hypot(x, y), u = Math.sqrt((r + x) / 2), v = Math.sign(y || 1) * Math.sqrt(Math.max(0, (r - x) / 2)); return [u, v]; };
const conj = ([x, y]: C): C => [x, -y];
const cpow = ([x, y]: C, t: number): C => { const r = Math.hypot(x, y), a = Math.atan2(y, x); return [r ** t * Math.cos(a * t), r ** t * Math.sin(a * t)]; };

/**
 * U^t for a 2x2 unitary (principal branch of each eigenvalue's phase). Used to draw a gate as a continuous path: at t = 0.5 the
 * state really is half-way along the rotation the gate performs, not a blend of before and after.
 */
export function power(m: Mat2, t: number): number[] {
  if (t >= 1) return [...m];
  const a: C = [m[0], m[1]], b: C = [m[2], m[3]], c: C = [m[4], m[5]], d: C = [m[6], m[7]];
  const tr = cadd(a, d), det = csub(cmul(a, d), cmul(b, c));
  const disc = csqrt(csub(cmul(tr, tr), cmul([4, 0], det)));
  const l1 = cmul([0.5, 0], cadd(tr, disc)), l2 = cmul([0.5, 0], csub(tr, disc));
  if (Math.hypot(b[0], b[1], c[0], c[1]) < 1e-14) { const p = cpow(a, t), q = cpow(d, t); return [p[0], p[1], 0, 0, 0, 0, q[0], q[1]]; }
  if (Math.hypot(...csub(l1, l2)) < 1e-12) { const p = cpow(l1, t); return [p[0], p[1], 0, 0, 0, 0, p[0], p[1]]; }
  // eigenvectors (b, l - a), normalised; unitary => orthonormal
  const vec = (l: C) => { const v1 = b, v2 = csub(l, a), nrm = Math.hypot(...v1, ...v2); return [[v1[0] / nrm, v1[1] / nrm] as C, [v2[0] / nrm, v2[1] / nrm] as C]; };
  const [u1, u2] = vec(l1), [w1, w2] = vec(l2);
  const p = cpow(l1, t), q = cpow(l2, t);
  // sum_k lambda_k^t v_k v_k^dagger
  const e = (x: C, y: C, z: C, w: C) => cadd(cmul(p, cmul(x, conj(y))), cmul(q, cmul(z, conj(w))));
  const A = e(u1, u1, w1, w1), B = e(u1, u2, w1, w2), Cc = e(u2, u1, w2, w1), D = e(u2, u2, w2, w2);
  return [A[0], A[1], B[0], B[1], Cc[0], Cc[1], D[0], D[1]];
}

/** SWAP^t on the {01, 10} pair: |sym> keeps phase 1, |anti> gets e^{i pi t}. */
export function swapPower(t: number): number[] {
  const w: C = [Math.cos(Math.PI * t), Math.sin(Math.PI * t)];
  return [(1 + w[0]) / 2, w[1] / 2, (1 - w[0]) / 2, -w[1] / 2, (1 - w[0]) / 2, -w[1] / 2, (1 + w[0]) / 2, w[1] / 2];
}

export function zero(n: number): State {
  const re = new Float64Array(1 << n), im = new Float64Array(1 << n);
  re[0] = 1;
  return { n, re, im };
}
export const copy = (s: State): State => ({ n: s.n, re: s.re.slice(), im: s.im.slice() });

/** Apply one op, or the fraction t of it (0..1). */
export function applyOp(s: State, op: Op, t = 1, k: Kernel = tsKernel) {
  if (op.gate === "SWAP") return k.applyPair(s, op.qubits[0], op.qubits[1], t >= 1 ? matrix("SWAP") : swapPower(t));
  const m = matrix(op.gate, op.theta);
  const mt = t >= 1 ? m : power(m, t);
  const n = arity(op.gate);
  const target = op.qubits[n - 1];
  const controls = op.qubits.slice(0, n - 1).reduce((acc, q) => acc | (1 << q), 0);
  k.apply1(s, target, controls, mt);
}

/** States after every step: states[0] is |0...0>, states[k] after step k. */
export function run(c: Circuit, k: Kernel = tsKernel): State[] {
  const out = [zero(c.qubits)];
  for (const step of c.steps) {
    const s = copy(out[out.length - 1]);
    for (const op of step) applyOp(s, op, 1, k);
    out.push(s);
  }
  return out;
}

/** State at a fractional position along the circuit (2.5 = halfway through step 3), from precomputed step states. */
export function stateAt(c: Circuit, states: State[], pos: number): State {
  const k = Math.max(0, Math.min(c.steps.length, Math.floor(pos))), f = pos - k;
  if (k >= c.steps.length || f <= 0) return states[k];
  const s = copy(states[k]);
  for (const op of c.steps[k]) applyOp(s, op, f);
  return s;
}

export function probabilities({ re, im }: State): Float64Array {
  const p = new Float64Array(re.length);
  for (let i = 0; i < re.length; i++) p[i] = re[i] * re[i] + im[i] * im[i];
  return p;
}
export const norm = (s: State) => probabilities(s).reduce((a, b) => a + b, 0);

/** Bloch vector of one qubit (from its reduced density matrix). Length 1 = pure; shorter = entangled with the others (or noisy). */
export function bloch({ n, re, im }: State, q: number): [number, number, number] {
  const bit = 1 << q;
  let p0 = 0, p1 = 0, xr = 0, xi = 0;
  for (let i = 0; i < 1 << n; i++) {
    if (i & bit) continue;
    const j = i | bit;
    p0 += re[i] * re[i] + im[i] * im[i]; p1 += re[j] * re[j] + im[j] * im[j];
    // rho01 = sum a_i conj(a_j)
    xr += re[i] * re[j] + im[i] * im[j]; xi += im[i] * re[j] - re[i] * im[j];
  }
  return [2 * xr, -2 * xi, p0 - p1];
}

/** Reduced 4x4 density matrix of qubits (a, b), row/col index = 2*bit_b + bit_a, as [re, im] flattened. */
export function pairRho({ n, re, im }: State, a: number, b: number) {
  const R = new Float64Array(16), I = new Float64Array(16);
  const ba = 1 << a, bb = 1 << b, rest = (1 << n) - 1 - ba - bb;
  for (let base = 0; base < 1 << n; base++) {
    if (base & ~rest) continue;
    const idx = [base, base | ba, base | bb, base | ba | bb];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
      const x = idx[r], y = idx[c];
      R[r * 4 + c] += re[x] * re[y] + im[x] * im[y];
      I[r * 4 + c] += im[x] * re[y] - re[x] * im[y];
    }
  }
  return { R, I };
}

/** Eigenvalues of a Hermitian 4x4 (given as re/im) via the 8x8 real symmetric embedding and Jacobi sweeps. */
export function hermitianEigen4(R: Float64Array, I: Float64Array): number[] {
  const A = Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => {
    const r = i % 4, c = j % 4;
    return i < 4 === j < 4 ? R[r * 4 + c] : i < 4 ? -I[r * 4 + c] : I[r * 4 + c];
  }));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < 8; p++) for (let q = p + 1; q < 8; q++) off += A[p][q] ** 2;
    if (off < 1e-24) break;
    for (let p = 0; p < 8; p++) for (let q = p + 1; q < 8; q++) {
      if (Math.abs(A[p][q]) < 1e-30) continue;
      const th = 0.5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]), c = Math.cos(th), s = Math.sin(th);
      for (let k = 0; k < 8; k++) { const x = A[k][p], y = A[k][q]; A[k][p] = c * x - s * y; A[k][q] = s * x + c * y; }
      for (let k = 0; k < 8; k++) { const x = A[p][k], y = A[q][k]; A[p][k] = c * x - s * y; A[q][k] = s * x + c * y; }
    }
  }
  const ev = A.map((r, i) => r[i]).sort((x, y) => x - y);
  return [ev[0], ev[2], ev[4], ev[6]]; // each eigenvalue appears twice in the embedding
}

/**
 * Negativity of the pair (a, b): sum of |negative eigenvalues| of the partial transpose of their reduced state. For two qubits it is
 * > 0 exactly when the pair is entangled (Peres-Horodecki); 0.5 for a Bell pair. The scene's entanglement field is drawn from it.
 */
export function negativity(s: State, a: number, b: number): number {
  const { R, I } = pairRho(s, a, b);
  // partial transpose on b: swap bit_b of row and column
  const PR = new Float64Array(16), PI = new Float64Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
    const r2 = (r & 1) | (c & 2), c2 = (c & 1) | (r & 2);
    PR[r2 * 4 + c2] = R[r * 4 + c]; PI[r2 * 4 + c2] = I[r * 4 + c];
  }
  return hermitianEigen4(PR, PI).filter((x) => x < 0).reduce((acc, x) => acc - x, 0);
}

/** Sample measurement outcomes of all qubits. Returns counts keyed by bitstring q(n-1)..q0. */
export function sample(p: ArrayLike<number>, n: number, shots: number, rng: Rng): Record<string, number> {
  const cdf = new Float64Array(p.length);
  let acc = 0;
  for (let i = 0; i < p.length; i++) { acc += p[i]; cdf[i] = acc; }
  const counts: Record<string, number> = {};
  for (let s = 0; s < shots; s++) {
    const u = rng.u() * acc;
    let lo = 0, hi = cdf.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] < u) lo = mid + 1; else hi = mid; }
    const key = lo.toString(2).padStart(n, "0");
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** Total variation distance between a distribution and observed or noisy probabilities, both keyed by bitstring. */
export function tvd(a: Record<string, number>, b: Record<string, number>) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let s = 0;
  for (const k of keys) s += Math.abs((a[k] ?? 0) - (b[k] ?? 0));
  return s / 2;
}
export function distribution(p: ArrayLike<number>, n: number, eps = 1e-12): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < p.length; i++) if (p[i] > eps) out[i.toString(2).padStart(n, "0")] = p[i];
  return out;
}
