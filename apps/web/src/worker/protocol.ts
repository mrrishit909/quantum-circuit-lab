// Messages between the page and the simulation worker (Rust/WASM kernel, TypeScript fallback).
import type { BackendInfo, Circuit, Noise } from "@quantum/domain";

export interface StepStates { n: number; re: Float64Array[]; im: Float64Array[] }
export interface ShotResult { shots: number; ideal: Record<string, number>; counts: Record<string, number>; noisy?: Record<string, number>; noisyCounts?: Record<string, number>; ms: number; engine: "statevector" | "density-matrix" | "stabilizer" }
export interface HardwareResult { counts: Record<string, number>; expected: Record<string, number>; swaps: number; twoQubitGates: number; depth: number; finalLayout: number[] }
export interface BenchRow { qubits: number; tsMs: number; wasmMs: number }

export type ToWorker =
  | { type: "init"; wasmUrl: string }
  | { type: "states"; id: number; circuit: Circuit }
  | { type: "shots"; id: number; circuit: Circuit; shots: number; seed: number; noise: Noise | null }
  | { type: "hardware"; id: number; circuit: Circuit; shots: number; seed: number }
  | { type: "backend"; id: number }
  | { type: "bench"; id: number; sizes: number[] };

export type FromWorker =
  | { type: "ready"; wasm: boolean; ms: number; error?: string }
  | { type: "states"; id: number; states: StepStates; ms: number }
  | { type: "shots"; id: number; result: ShotResult }
  | { type: "hardware"; id: number; result: HardwareResult }
  | { type: "backend"; id: number; info: BackendInfo }
  | { type: "bench"; id: number; rows: BenchRow[] }
  | { type: "error"; id: number; message: string };
