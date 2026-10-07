// Benchmark by qubit count: one layer (H on every qubit, then a CNOT chain) on the TypeScript and Rust/WASM kernels.
// node scripts/bench.ts [wasmFile] > docs/benchmark.json
import { readFileSync } from "node:fs";
import { matrix, tsKernel, zero, type Kernel, type State } from "../packages/domain/src/index.ts";
import { loadWasm } from "../packages/domain/src/wasm.ts";

const file = process.argv[2] ?? "packages/domain/wasm/statevector.wasm";
const H = matrix("H"), X = matrix("X");
const layer = (k: Kernel, s: State) => { for (let q = 0; q < s.n; q++) k.apply1(s, q, 0, H); for (let q = 0; q + 1 < s.n; q++) k.apply1(s, q + 1, 1 << q, X); };
const time = (f: () => void, reps: number) => { const t: number[] = []; for (let i = 0; i < reps; i++) { const t0 = performance.now(); f(); t.push(performance.now() - t0); } return t.sort((a, b) => a - b)[Math.floor(reps / 2)]; };
const rows = [];
for (const n of [8, 10, 12, 14, 16, 18, 20, 22, 24]) {
  const reps = n <= 16 ? 9 : n <= 20 ? 5 : 3;
  const ts = zero(n);
  const tsMs = time(() => layer(tsKernel, ts), reps);
  const w = await loadWasm(readFileSync(file)); // fresh module per size: the resident state never sees memory growth
  const ws = w.zero(n);
  const wasmMs = time(() => layer(w.kernel, ws), reps);
  rows.push({ qubits: n, gatesPerLayer: 2 * n - 1, amplitudesMiB: +(((1 << n) * 16) / 2 ** 20).toFixed(2), tsMsPerLayer: +tsMs.toFixed(3), wasmMsPerLayer: +wasmMs.toFixed(3), speedup: +(tsMs / wasmMs).toFixed(2) });
}
console.log(JSON.stringify({ machine: `${process.platform} ${process.arch}, Node ${process.version}`, wasm: file, rows }, null, 1));
