// Stabilizer simulator (Aaronson & Gottesman, "Improved simulation of stabilizer circuits", 2004): a 2n x (2n+1) bit tableau, so
// Clifford circuits on hundreds of qubits fit where a state vector would need 2^n amplitudes: a 500-qubit GHZ circuit applies in
// ~3 ms, and measuring is O(n^2) per qubit (~0.3 s for one full 500-qubit shot). Supports
// H, S, Sdg, X, Y, Z, CNOT, CZ, SWAP; anything else (T, rotations, CCX) is not Clifford and is refused.
import type { Circuit, Op } from "./circuit.ts";
import type { Rng } from "./rng.ts";

export const CLIFFORD = new Set(["H", "S", "Sdg", "X", "Y", "Z", "CNOT", "CZ", "SWAP"]);
export const isClifford = (c: Circuit) => c.steps.every((st) => st.every((o) => CLIFFORD.has(o.gate)));

export class Tableau {
  n: number;
  x: Uint8Array[]; z: Uint8Array[]; r: Uint8Array;
  constructor(n: number) {
    this.n = n;
    this.x = Array.from({ length: 2 * n + 1 }, () => new Uint8Array(n));
    this.z = Array.from({ length: 2 * n + 1 }, () => new Uint8Array(n));
    this.r = new Uint8Array(2 * n + 1);
    for (let i = 0; i < n; i++) { this.x[i][i] = 1; this.z[i + n][i] = 1; } // destabilizers X_i, stabilizers Z_i
  }
  clone() { const t = new Tableau(this.n); t.x = this.x.map((a) => a.slice()); t.z = this.z.map((a) => a.slice()); t.r = this.r.slice(); return t; }
  h(a: number) { for (let i = 0; i < 2 * this.n; i++) { this.r[i] ^= this.x[i][a] & this.z[i][a]; [this.x[i][a], this.z[i][a]] = [this.z[i][a], this.x[i][a]]; } }
  s(a: number) { for (let i = 0; i < 2 * this.n; i++) { this.r[i] ^= this.x[i][a] & this.z[i][a]; this.z[i][a] ^= this.x[i][a]; } }
  cnot(a: number, b: number) {
    for (let i = 0; i < 2 * this.n; i++) {
      this.r[i] ^= this.x[i][a] & this.z[i][b] & (this.x[i][b] ^ this.z[i][a] ^ 1);
      this.x[i][b] ^= this.x[i][a]; this.z[i][a] ^= this.z[i][b];
    }
  }
  apply(o: Op) {
    const [a, b] = o.qubits;
    switch (o.gate) {
      case "H": return this.h(a);
      case "S": return this.s(a);
      case "Sdg": this.s(a); this.s(a); return this.s(a);
      case "Z": this.s(a); return this.s(a);
      case "X": this.h(a); this.s(a); this.s(a); return this.h(a);
      case "Y": this.s(a); this.s(a); this.h(a); this.s(a); this.s(a); return this.h(a); // Y = i X Z: up to a global phase
      case "CNOT": return this.cnot(a, b);
      case "CZ": this.h(b); this.cnot(a, b); return this.h(b);
      case "SWAP": this.cnot(a, b); this.cnot(b, a); return this.cnot(a, b);
      default: throw new Error(`${o.gate} is not a Clifford gate`);
    }
  }
  private g(x1: number, z1: number, x2: number, z2: number) {
    if (!x1 && !z1) return 0;
    if (x1 && z1) return z2 - x2;
    if (x1 && !z1) return z2 * (2 * x2 - 1);
    return x2 * (1 - 2 * z2);
  }
  private rowsum(h: number, i: number) {
    let e = 2 * this.r[h] + 2 * this.r[i];
    for (let j = 0; j < this.n; j++) e += this.g(this.x[i][j], this.z[i][j], this.x[h][j], this.z[h][j]);
    this.r[h] = ((e % 4) + 4) % 4 === 0 ? 0 : 1;
    for (let j = 0; j < this.n; j++) { this.x[h][j] ^= this.x[i][j]; this.z[h][j] ^= this.z[i][j]; }
  }
  /** Measure qubit a in the Z basis. `random` says whether the outcome was a coin flip (then rng decides) or determined. */
  measure(a: number, rng: Rng): { bit: number; random: boolean } {
    const n = this.n;
    let p = -1;
    for (let i = n; i < 2 * n; i++) if (this.x[i][a]) { p = i; break; }
    if (p >= 0) {
      for (let i = 0; i < 2 * n; i++) if (i !== p && this.x[i][a]) this.rowsum(i, p);
      this.x[p - n] = this.x[p].slice(); this.z[p - n] = this.z[p].slice(); this.r[p - n] = this.r[p];
      this.x[p].fill(0); this.z[p].fill(0); this.z[p][a] = 1;
      this.r[p] = rng.u() < 0.5 ? 0 : 1;
      return { bit: this.r[p], random: true };
    }
    const s = 2 * n;
    this.x[s].fill(0); this.z[s].fill(0); this.r[s] = 0;
    for (let i = 0; i < n; i++) if (this.x[i][a]) this.rowsum(s, i + n);
    return { bit: this.r[s], random: false };
  }
}

export function stabilizerRun(c: Circuit): Tableau {
  if (!isClifford(c)) throw new Error("circuit has non-Clifford gates; use the state-vector simulator");
  const t = new Tableau(c.qubits);
  for (const st of c.steps) for (const o of st) t.apply(o);
  return t;
}

/** Measure every qubit `shots` times (each shot on a copy). Also returns how many measurements were random in the first shot. */
export function stabilizerSample(c: Circuit, shots: number, rng: Rng) {
  const t0 = stabilizerRun(c);
  const counts: Record<string, number> = {};
  let randomBits = 0;
  for (let s = 0; s < shots; s++) {
    const t = t0.clone();
    let key = "";
    let rnd = 0;
    for (let q = 0; q < c.qubits; q++) { const m = t.measure(q, rng); key = m.bit + key; rnd += m.random ? 1 : 0; }
    if (s === 0) randomBits = rnd;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return { counts, randomBits };
}
