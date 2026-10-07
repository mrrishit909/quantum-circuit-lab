// Application state (the source of truth). The scene and panels render it; motion only animates between its values.
import { useSyncExternalStore } from "react";
import { TEMPLATES, NO_NOISE, arity, validate, type Circuit, type Gate, type Noise, type Op, type State } from "@quantum/domain";
import { next, type Collapse, type JourneyEvent, type View } from "./journey.ts";
import { makeProvider, type DataProvider, type Job, type SavedCircuit } from "./provider.ts";
import type { ShotResult, StepStates } from "./worker/protocol.ts";
import { SimClient } from "./worker/client.ts";

export interface AppState {
  view: View;
  circuit: Circuit;
  templateId: string | null;
  /** integer step the user is on (0 = before the first column); the scene tweens a fractional position toward it */
  step: number;
  playing: boolean;
  states: State[] | null;
  focus: { q: number; s: number };
  pending: { gate: Gate; qubits: number[]; s: number } | null; // a multi-qubit gate waiting for its other qubit(s)
  shots: number;
  noiseOn: boolean;
  noise: Noise;
  results: (ShotResult & { tvdIdealNoisy?: number }) | null;
  running: boolean;
  collapse: { phase: Collapse; outcome: string | null };
  job: (Job & { submittedAt: number }) | null;
  backendOnline: boolean;
  saved: SavedCircuit | null;
  shareUrl: string | null;
  engine: { wasm: boolean; ms: number; error?: string } | null;
  listView: boolean;
  reduced: boolean;
  motionPaused: boolean;
  hud: boolean;
  palette: boolean;
  help: boolean;
  webgl: "ok" | "lost" | "unsupported";
  announce: string;
  error: string | null;
}

const bell = TEMPLATES[0];
const initial: AppState = {
  view: "intro0", circuit: bell.circuit, templateId: bell.id, step: 0, playing: false, states: null, focus: { q: 0, s: 0 }, pending: null,
  shots: 1000, noiseOn: false, noise: { depol1: 0.01, depol2: 0.03, damping: 0.02, readout: 0.02 }, results: null, running: false,
  collapse: { phase: "idle", outcome: null }, job: null, backendOnline: true, saved: null, shareUrl: null, engine: null,
  listView: false, reduced: false, motionPaused: false, hud: false, palette: false, help: false, webgl: "ok", announce: "", error: null,
};

let state: AppState = initial;
const subs = new Set<() => void>();
export const get = () => state;
export function set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  for (const s of subs) s();
}
export function useApp<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => sel(state), () => sel(initial));
}

export const provider: DataProvider = makeProvider();
export let worker: SimClient | null = null;
export const send = (e: JourneyEvent) => set((s) => ({ view: next(s.view, e) }));
export const say = (announce: string) => set({ announce });
const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export async function boot() {
  worker = new SimClient({ type: "init", wasmUrl: `${base}/statevector.wasm` });
  set({ engine: await worker.ready });
  await recompute();
}

let seq = 0;
/** Recompute the step states after any edit (in the worker, on the WASM kernel). */
export async function recompute() {
  if (!worker) return;
  const my = ++seq, c = state.circuit;
  const m = await worker.call<"states">({ type: "states", circuit: c });
  if (my !== seq) return;
  const st = m.states.re.map((re, k) => ({ n: m.states.n, re, im: m.states.im[k] }));
  set((s) => ({ states: st, step: Math.min(s.step, c.steps.length) }));
}

export function setCircuit(c: Circuit, templateId: string | null = null, step?: number) {
  const errors = validate(c);
  if (errors.length) { set({ error: errors.join("; ") }); return; }
  set((s) => ({ circuit: c, templateId, results: null, collapse: { phase: "idle", outcome: null }, step: step ?? Math.min(s.step, c.steps.length), pending: null, error: null, shareUrl: null }));
  recompute();
}

export function loadTemplate(id: string) {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return;
  setCircuit(t.circuit, t.id, 0);
  say(`Loaded ${t.name}: ${t.circuit.qubits} qubits, ${t.circuit.steps.length} steps. ${t.summary}.`);
}

export function goStep(k: number) {
  const s = Math.max(0, Math.min(state.circuit.steps.length, k));
  set({ step: s });
  const ops = state.circuit.steps[s - 1];
  say(s === 0 ? "Before the first step: all qubits in |0>." : `After step ${s}: ${ops.map((o) => `${o.gate} on ${o.qubits.map((q) => `q${q}`).join(", ")}`).join("; ") || "no gates"}.`);
}

/** Place a gate at (qubit, step). Multi-qubit gates take one click per qubit: controls first, target last. */
export function place(gate: Gate, q: number, s: number, theta?: number) {
  const c = state.circuit;
  const need = arity(gate);
  if (need > 1) {
    const p = state.pending && state.pending.gate === gate && state.pending.s === s ? state.pending : { gate, qubits: [] as number[], s };
    if (p.qubits.includes(q)) return;
    const qs = [...p.qubits, q];
    if (qs.length < need) { set({ pending: { gate, qubits: qs, s } }); say(`${gate}: ${qs.length} of ${need} qubits chosen. Choose ${need - qs.length} more in step ${s + 1}.`); return; }
    set({ pending: null });
    return put({ gate, qubits: qs }, s);
  }
  return put({ gate, qubits: [q], ...(["RX", "RY", "RZ"].includes(gate) ? { theta: theta ?? Math.PI / 2 } : {}) }, s);
}

function put(op: Op, s: number) {
  const c = state.circuit;
  const steps = c.steps.map((st) => [...st]);
  while (steps.length <= s) steps.push([]);
  // a gate replaces whatever already touches those qubits in this step
  steps[s] = steps[s].filter((o) => !o.qubits.some((q) => op.qubits.includes(q)));
  steps[s].push(op);
  setCircuit({ ...c, steps }, null, s + 1);
  say(`Placed ${op.gate} on ${op.qubits.map((q) => `q${q}`).join(" and ")} in step ${s + 1}.`);
}

export function removeAt(q: number, s: number) {
  const c = state.circuit;
  if (!c.steps[s]) return;
  const steps = c.steps.map((st, k) => (k === s ? st.filter((o) => !o.qubits.includes(q)) : st));
  while (steps.length && steps[steps.length - 1].length === 0) steps.pop();
  setCircuit({ ...c, steps }, null);
}

export function setQubits(n: number) {
  const c = state.circuit;
  const nn = Math.max(1, Math.min(8, n));
  const steps = c.steps.map((st) => st.filter((o) => o.qubits.every((q) => q < nn)));
  setCircuit({ qubits: nn, steps }, null);
}

export async function runShots() {
  if (!worker) return;
  set({ running: true, collapse: { phase: "idle", outcome: null } });
  try {
    let r: ShotResult;
    if (provider.simulate) {
      const t0 = performance.now(), s = await provider.simulate(state.circuit, state.shots, state.noiseOn ? state.noise : null);
      const x = s.result as Partial<ShotResult>;
      r = { shots: state.shots, ideal: x.ideal ?? {}, counts: x.counts ?? {}, noisy: x.noisy, noisyCounts: x.noisyCounts, ms: performance.now() - t0, engine: `server ${s.backendType}` as ShotResult["engine"] };
    } else r = (await worker.call<"shots">({ type: "shots", circuit: state.circuit, shots: state.shots, seed: Date.now() % 1e9, noise: state.noiseOn ? state.noise : null })).result;
    const tvdIdealNoisy = r.noisy ? Object.keys({ ...r.ideal, ...r.noisy }).reduce((a, k) => a + Math.abs((r.ideal[k] ?? 0) - (r.noisy![k] ?? 0)), 0) / 2 : undefined;
    set({ results: { ...r, tvdIdealNoisy }, running: false });
    const top = Object.entries(r.noisyCounts ?? r.counts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}: ${v}`).join(", ");
    say(`${r.shots} shots${r.noisy ? " with noise" : ""}. Most frequent: ${top}.${tvdIdealNoisy !== undefined ? ` Noise moved the distribution by ${(tvdIdealNoisy * 100).toFixed(1)} percent (total variation).` : ""}`);
  } catch (e) { set({ running: false, error: (e as Error).message }); }
}

/** Measure once: draw one outcome from the ideal distribution and collapse the bars onto it. */
export function measureOnce() {
  const st = state.states?.[state.circuit.steps.length];
  if (!st) return;
  let u = Math.random(), k = 0;
  for (; k < st.re.length; k++) { u -= st.re[k] ** 2 + st.im[k] ** 2; if (u <= 0) break; }
  const outcome = Math.min(k, st.re.length - 1).toString(2).padStart(state.circuit.qubits, "0");
  set({ collapse: { phase: state.reduced ? "collapsed" : "collapsing", outcome } });
  say(`Measured: ${outcome}. The state collapses to |${outcome}>.`);
}

let poll: ReturnType<typeof setInterval> | null = null;
export async function submitHardware() {
  if (!worker) return;
  const c = state.circuit;
  try {
    const id = await provider.submitJob(c, state.shots, async () => (await worker!.call<"hardware">({ type: "hardware", circuit: c, shots: state.shots, seed: 7 })).result);
    set({ job: { id, status: "queued", position: 2, etaS: 6, submittedAt: Date.now() } });
    say("Submitted to the mock backend Linden-5. Queued.");
    if (poll) clearInterval(poll);
    poll = setInterval(async () => {
      try {
        const j = await provider.job(id);
        set((s) => ({ job: { ...j, submittedAt: s.job?.submittedAt ?? Date.now() } }));
        if (j.status === "completed" || j.status === "failed") {
          clearInterval(poll!); poll = null;
          say(j.status === "completed" ? `Hardware job finished: ${j.result?.swaps} SWAPs inserted, ${j.result?.twoQubitGates} two-qubit gates.` : `Hardware job failed: ${j.message}`);
        }
      } catch (e) { set({ error: (e as Error).message }); }
    }, 500);
  } catch (e) { set({ error: (e as Error).message }); }
}

export async function setBackendOnline(online: boolean) {
  provider.backendOnline = online;
  const p = provider as DataProvider & { setBackend?: (o: boolean) => Promise<void> };
  await p.setBackend?.(online);
  set({ backendOnline: online });
  say(online ? "Linden-5 is back online. Queued jobs resume." : "Linden-5 is offline. Jobs stay queued and are retried.");
}

export async function save() {
  const s = await provider.saveCircuit(state.templateId ?? "my circuit", state.circuit, state.saved ?? undefined);
  set({ saved: s });
  say(`Saved, version ${s.version}.`);
}
export async function share() {
  const url = await provider.share(state.circuit, state.saved ?? undefined);
  set({ shareUrl: url });
  try { await navigator.clipboard?.writeText(url); } catch { /* clipboard blocked: the link is shown instead */ }
  say("Share link created and copied.");
}
export { NO_NOISE };
