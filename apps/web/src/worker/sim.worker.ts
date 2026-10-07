/// <reference lib="webworker" />
// Simulation off the main thread: step states (for the Bloch spheres and amplitudes), shots, exact noise, the mock hardware backend
// and the in-browser benchmark. Uses the Rust/WASM kernel when it loads; the TypeScript kernel otherwise.
import { MockQpu, distribution, isClifford, matrix, noisyProbabilities, probabilities, rng, run, sample, stabilizerSample, tsKernel, zero, type Kernel, type State } from "@quantum/domain";
import { loadWasm, type WasmSim } from "../../../../packages/domain/src/wasm.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";

const post = (m: FromWorker, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
let kernel: Kernel = tsKernel;
let wasmBytes: ArrayBuffer | null = null;
const qpu = new MockQpu();

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  try {
    if (m.type === "init") {
      const t0 = performance.now();
      try {
        wasmBytes = await (await fetch(m.wasmUrl)).arrayBuffer();
        kernel = (await loadWasm(wasmBytes)).kernel;
        post({ type: "ready", wasm: true, ms: performance.now() - t0 });
      } catch (e) { post({ type: "ready", wasm: false, ms: performance.now() - t0, error: String(e) }); }
    } else if (m.type === "states") {
      const t0 = performance.now();
      const st = run(m.circuit, kernel);
      const re = st.map((s) => s.re), im = st.map((s) => s.im);
      post({ type: "states", id: m.id, states: { n: m.circuit.qubits, re, im }, ms: performance.now() - t0 }, [...re.map((a) => a.buffer), ...im.map((a) => a.buffer)]);
    } else if (m.type === "shots") {
      const t0 = performance.now(), n = m.circuit.qubits, r = rng(m.seed);
      if (!m.noise && n > 12 && isClifford(m.circuit)) {
        const { counts } = stabilizerSample(m.circuit, m.shots, r);
        return post({ type: "shots", id: m.id, result: { shots: m.shots, ideal: {}, counts, ms: performance.now() - t0, engine: "stabilizer" } });
      }
      const p = probabilities(run(m.circuit, kernel).at(-1)!);
      const ideal = distribution(p, n), counts = sample(p, n, m.shots, r);
      if (!m.noise) return post({ type: "shots", id: m.id, result: { shots: m.shots, ideal, counts, ms: performance.now() - t0, engine: "statevector" } });
      const { noisy } = noisyProbabilities(m.circuit, m.noise, kernel);
      post({ type: "shots", id: m.id, result: { shots: m.shots, ideal, counts, noisy: distribution(noisy, n), noisyCounts: sample(noisy, n, m.shots, rng(m.seed + 1)), ms: performance.now() - t0, engine: "density-matrix" } });
    } else if (m.type === "hardware") {
      const tr = qpu.transpile(m.circuit);
      const ex = qpu.execute(tr, m.shots, rng(m.seed));
      post({ type: "hardware", id: m.id, result: { ...ex, swaps: tr.swaps, twoQubitGates: tr.twoQubitGates, depth: tr.depth, finalLayout: tr.finalLayout } });
    } else if (m.type === "backend") {
      post({ type: "backend", id: m.id, info: qpu.describe() });
    } else if (m.type === "bench") {
      const H = matrix("H"), X = matrix("X");
      const layer = (k: Kernel, s: State) => { for (let q = 0; q < s.n; q++) k.apply1(s, q, 0, H); for (let q = 0; q + 1 < s.n; q++) k.apply1(s, q + 1, 1 << q, X); };
      const time = (f: () => void) => { const t0 = performance.now(); f(); return performance.now() - t0; };
      const rows = [];
      for (const n of m.sizes) {
        const ts = zero(n);
        let wasmMs = NaN;
        if (wasmBytes) { const w: WasmSim = await loadWasm(wasmBytes); const ws = w.zero(n); layer(w.kernel, ws); wasmMs = time(() => layer(w.kernel, ws)); }
        layer(tsKernel, ts);
        rows.push({ qubits: n, tsMs: time(() => layer(tsKernel, ts)), wasmMs });
      }
      post({ type: "bench", id: m.id, rows });
    }
  } catch (e) {
    post({ type: "error", id: "id" in m ? m.id : -1, message: e instanceof Error ? e.message : String(e) });
  }
};
