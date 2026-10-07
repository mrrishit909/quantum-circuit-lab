// Hardware adapter interface and a mock backend. A real provider would implement the same three calls (describe, transpile,
// execute) over its API; here "Linden-5" is an invented 5-qubit device with a linear coupling map and made-up calibration numbers.
// Transpiling decomposes Toffolis into CNOT + T gates and inserts SWAPs so every two-qubit gate acts on neighbours.
import type { Circuit, Op } from "./circuit.ts";
import { noisyProbabilities, type Noise } from "./noise.ts";
import { distribution, sample } from "./statevector.ts";
import type { Rng } from "./rng.ts";

export interface BackendInfo { id: string; name: string; qubits: number; coupling: [number, number][]; noise: Noise; simulated: true; queueSecondsPerJob: number }
export interface Transpiled { circuit: Circuit; finalLayout: number[]; swaps: number; twoQubitGates: number; depth: number }
export interface HardwareAdapter {
  describe(): BackendInfo;
  transpile(c: Circuit): Transpiled;
  execute(t: Transpiled, shots: number, rng: Rng): { counts: Record<string, number>; expected: Record<string, number> };
}

const op = (gate: Op["gate"], ...qubits: number[]): Op => ({ gate, qubits });

/** Toffoli as 6 CNOTs, 7 T/T-dagger and 2 H (Nielsen & Chuang, fig. 4.9). */
export function decomposeCcx(a: number, b: number, c: number): Op[] {
  return [op("H", c), op("CNOT", b, c), op("Tdg", c), op("CNOT", a, c), op("T", c), op("CNOT", b, c), op("Tdg", c), op("CNOT", a, c),
    op("T", b), op("T", c), op("H", c), op("CNOT", a, b), op("T", a), op("Tdg", b), op("CNOT", a, b)];
}

export class MockQpu implements HardwareAdapter {
  info: BackendInfo = {
    id: "linden-5", name: "Linden-5 (mock, simulated)", qubits: 5, coupling: [[0, 1], [1, 2], [2, 3], [3, 4]],
    noise: { depol1: 0.001, depol2: 0.012, damping: 0.002, readout: 0.02 }, simulated: true, queueSecondsPerJob: 2,
  };
  describe() { return this.info; }

  transpile(c: Circuit): Transpiled {
    if (c.qubits > this.info.qubits) throw new Error(`${this.info.name} has ${this.info.qubits} qubits; the circuit needs ${c.qubits}`);
    const ops: Op[] = c.steps.flat().flatMap((o) => (o.gate === "CCX" ? decomposeCcx(o.qubits[0], o.qubits[1], o.qubits[2]) : [o]));
    // layout[l] = physical qubit holding logical l; linear chain 0-1-2-3-4
    const layout = Array.from({ length: c.qubits }, (_, i) => i);
    const out: Op[] = [];
    let swaps = 0;
    const swapPhys = (p: number, q: number) => {
      out.push(op("SWAP", p, q)); swaps++;
      const lp = layout.indexOf(p), lq = layout.indexOf(q);
      if (lp >= 0) layout[lp] = q;
      if (lq >= 0) layout[lq] = p;
    };
    // for each two-qubit gate on non-neighbours, move one end along the chain; which end is chosen by the distance the next
    // LOOKAHEAD two-qubit gates would then need (a greedy router, not an optimal one)
    const LOOKAHEAD = 4;
    const cost = (lay: number[], from: number) => {
      let c = 0, seen = 0;
      for (let k = from; k < ops.length && seen < LOOKAHEAD; k++) if (ops[k].qubits.length === 2) { c += Math.abs(lay[ops[k].qubits[0]] - lay[ops[k].qubits[1]]) - 1; seen++; }
      return c;
    };
    const moved = (lay: number[], mover: number, toward: number) => {
      const l = [...lay];
      while (Math.abs(l[mover] - l[toward]) > 1) {
        const p = l[mover], q = p + Math.sign(l[toward] - p), other = l.indexOf(q);
        l[mover] = q; if (other >= 0) l[other] = p;
      }
      return l;
    };
    ops.forEach((o, idx) => {
      if (o.qubits.length === 1) { out.push({ ...o, qubits: [layout[o.qubits[0]]] }); return; }
      const [la, lb] = o.qubits;
      if (Math.abs(layout[la] - layout[lb]) > 1) {
        const mover = cost(moved(layout, la, lb), idx + 1) <= cost(moved(layout, lb, la), idx + 1) ? la : lb, toward = mover === la ? lb : la;
        while (Math.abs(layout[mover] - layout[toward]) > 1) { const p = layout[mover]; swapPhys(p, p + Math.sign(layout[toward] - p)); }
      }
      out.push({ ...o, qubits: [layout[la], layout[lb]] });
    });
    // as-soon-as-possible layers: each op goes in the first layer after the last op on any of its qubits (damping is charged per layer)
    const free: number[] = [], steps: Op[][] = [];
    for (const o of out) {
      const L = Math.max(0, ...o.qubits.map((q) => free[q] ?? 0));
      (steps[L] ??= []).push(o);
      for (const q of o.qubits) free[q] = L + 1;
    }
    const circuit: Circuit = { qubits: Math.max(c.qubits, ...out.flatMap((o) => o.qubits.map((q) => q + 1))), steps };
    return { circuit, finalLayout: [...layout], swaps, twoQubitGates: out.filter((o) => o.qubits.length === 2).length, depth: steps.length };
  }

  execute(t: Transpiled, shots: number, rng: Rng) {
    const logical = t.finalLayout.length;
    const { noisy } = noisyProbabilities(t.circuit, this.info.noise);
    // read logical qubit l from physical qubit finalLayout[l]
    const remap = new Float64Array(1 << logical);
    for (let i = 0; i < noisy.length; i++) {
      let j = 0;
      for (let l = 0; l < logical; l++) if ((i >> t.finalLayout[l]) & 1) j |= 1 << l;
      remap[j] += noisy[i];
    }
    return { counts: sample(remap, logical, shots, rng), expected: distribution(remap, logical) };
  }
}
