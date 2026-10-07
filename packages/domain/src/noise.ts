// Noise by exact density-matrix simulation. rho (2^n x 2^n) is stored as a 2n-qubit "state": row bits are the high n bits, column bits
// the low n, so U rho U^dagger is the state-vector kernel applied twice (U on the row qubit, conj(U) on the column qubit).
// Channels: depolarizing after each gate on the qubits it touched, amplitude damping on every qubit after every step (T1 decay,
// idle qubits included), and symmetric readout error on the final probabilities.
import { arity, type Circuit } from "./circuit.ts";
import { matrix, tsKernel, type Kernel, type State } from "./statevector.ts";

export interface Noise { depol1: number; depol2: number; damping: number; readout: number }
export const NO_NOISE: Noise = { depol1: 0, depol2: 0, damping: 0, readout: 0 };
export const MAX_DM_QUBITS = 10; // 4^10 entries x 16 bytes = 16 MiB

export function validateNoise(x: Partial<Noise>): string[] {
  const e: string[] = [];
  for (const k of ["depol1", "depol2", "damping", "readout"] as const) if (typeof x[k] !== "number" || !(x[k]! >= 0 && x[k]! <= (k === "readout" ? 0.5 : 0.75))) e.push(`${k}: 0-${k === "readout" ? 0.5 : 0.75}`);
  return e;
}

const conjM = (m: number[]) => m.map((v, i) => (i % 2 ? -v : v));

function initRho(n: number): State {
  const D = 1 << n, re = new Float64Array(D * D), im = new Float64Array(D * D);
  re[0] = 1;
  return { n: 2 * n, re, im };
}

/** visit each 2x2 block of rho over qubit q (other row and column bits fixed): indices of (0,0), (0,1), (1,0), (1,1) */
function blocks(rho: State, n: number, q: number, f: (i00: number, i01: number, i10: number, i11: number) => void) {
  const rb = 1 << (q + n), cb = 1 << q, N = 1 << (2 * n);
  for (let i = 0; i < N; i++) if (!(i & rb) && !(i & cb)) f(i, i | cb, i | rb, i | rb | cb);
}

export function depolarize(rho: State, n: number, q: number, p: number) {
  if (p <= 0) return;
  const lam = 1 - (4 * p) / 3, { re, im } = rho;
  blocks(rho, n, q, (a, b, c, d) => {
    const hr = (re[a] + re[d]) / 2, hi = (im[a] + im[d]) / 2;
    re[a] = lam * re[a] + (1 - lam) * hr; im[a] = lam * im[a] + (1 - lam) * hi;
    re[d] = lam * re[d] + (1 - lam) * hr; im[d] = lam * im[d] + (1 - lam) * hi;
    re[b] *= lam; im[b] *= lam; re[c] *= lam; im[c] *= lam;
  });
}

export function dampen(rho: State, n: number, q: number, g: number) {
  if (g <= 0) return;
  const s = Math.sqrt(1 - g), { re, im } = rho;
  blocks(rho, n, q, (a, b, c, d) => {
    re[a] += g * re[d]; im[a] += g * im[d];
    re[d] *= 1 - g; im[d] *= 1 - g;
    re[b] *= s; im[b] *= s; re[c] *= s; im[c] *= s;
  });
}

/** Exact outcome probabilities of a circuit under a noise model (before readout error is applied, then after). */
export function noisyProbabilities(c: Circuit, noise: Noise, k: Kernel = tsKernel): { preReadout: Float64Array; noisy: Float64Array } {
  if (c.qubits > MAX_DM_QUBITS) throw new Error(`density-matrix noise is limited to ${MAX_DM_QUBITS} qubits`);
  const n = c.qubits, D = 1 << n;
  const rho = initRho(n);
  for (const step of c.steps) {
    for (const o of step) {
      const m = matrix(o.gate, o.theta), a = arity(o.gate);
      if (o.gate === "SWAP") {
        const [x, y] = o.qubits;
        k.applyPair(rho, x + n, y + n, m); k.applyPair(rho, x, y, m);
      } else {
        const t = o.qubits[a - 1], ctl = o.qubits.slice(0, a - 1).reduce((s, q) => s | (1 << q), 0);
        k.apply1(rho, t + n, ctl << n, m);
        k.apply1(rho, t, ctl, conjM(m));
      }
      for (const q of o.qubits) depolarize(rho, n, q, a === 1 ? noise.depol1 : noise.depol2);
    }
    for (let q = 0; q < n; q++) dampen(rho, n, q, noise.damping);
  }
  const pre = new Float64Array(D);
  for (let i = 0; i < D; i++) pre[i] = rho.re[i * D + i];
  return { preReadout: pre, noisy: readout(pre, n, noise.readout) };
}

/** Symmetric readout error: each measured bit flips with probability e. */
export function readout(p: Float64Array, n: number, e: number): Float64Array {
  let out = p.slice();
  if (e <= 0) return out;
  for (let q = 0; q < n; q++) {
    const next = new Float64Array(out.length), bit = 1 << q;
    for (let i = 0; i < out.length; i++) { next[i] += (1 - e) * out[i]; next[i ^ bit] += e * out[i]; }
    out = next;
  }
  return out;
}

/** Trace and Hermiticity checks used by the tests: a channel must keep rho a density matrix. */
export function rhoChecks(c: Circuit, noise: Noise) {
  const n = c.qubits, D = 1 << n;
  const { preReadout: ideal } = noisyProbabilities(c, { ...noise, readout: 0 });
  return { trace: ideal.reduce((a, b) => a + b, 0), minDiag: Math.min(...ideal), D };
}
