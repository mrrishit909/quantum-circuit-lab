// Per-frame runtime outside React: the motion orchestrator (the displayed circuit position tweening toward the store's step),
// the collapse script clock, and telemetry. The store stays the source of truth.
import { Orchestrator } from "@quantum/motion";
import { Telemetry } from "@quantum/telemetry";
import { stateAt, type State } from "@quantum/domain";
import { COLLAPSE_MS } from "./journey.ts";
import { get, set } from "./store.ts";

export const orchestrator = new Orchestrator();
export const telemetry = new Telemetry((s) => {
  const api = process.env.NEXT_PUBLIC_API_URL;
  if (api && typeof navigator !== "undefined") navigator.sendBeacon?.(`${api}/v1/telemetry`, new Blob([JSON.stringify(s)], { type: "application/json" }));
});

/** Scroll position inside the intro, as a fractional chapter 0..3 (written by Intro). */
export const introScroll = { f: 0 };

let lastStep = -1, lastCircuit: unknown = null, playAcc = 0, collapseT = 0;
const STEP_MS = 700;

/** Advance motion by one frame; returns the fractional circuit position to draw. */
export function frame(dtMs: number): number {
  const s = get();
  orchestrator.policy.reduced = s.reduced;
  orchestrator.policy.paused = s.motionPaused;
  if (s.circuit !== lastCircuit) { orchestrator.set("pos", [s.step]); lastCircuit = s.circuit; lastStep = s.step; }
  if (s.step !== lastStep) {
    const from = orchestrator.get("pos")?.[0] ?? s.step;
    orchestrator.to("pos", [s.step], Math.min(1600, STEP_MS * Math.abs(s.step - from)), "inOutSine");
    lastStep = s.step;
  }
  // auto-play: one step per STEP_MS + a short hold
  if (s.playing && !s.motionPaused && !orchestrator.busy("pos")) {
    playAcc += dtMs;
    if (playAcc > 350) { playAcc = 0; if (s.step < s.circuit.steps.length) set({ step: s.step + 1 }); else set({ playing: false }); }
  }
  if (s.collapse.phase === "collapsing" && !s.motionPaused) {
    collapseT += dtMs;
    if (collapseT >= COLLAPSE_MS) { collapseT = 0; set({ collapse: { ...s.collapse, phase: "collapsed" } }); }
  } else if (s.collapse.phase !== "collapsing") collapseT = 0;
  orchestrator.tick(Math.min(100, dtMs));
  return orchestrator.get("pos")?.[0] ?? s.step;
}
export const collapseFraction = () => Math.min(1, collapseT / COLLAPSE_MS);

/** The state to draw at a fractional position (interpolated with real fractional gates, see statevector.power). */
export function drawState(pos: number): State | null {
  const s = get();
  if (!s.states) return null;
  return stateAt(s.circuit, s.states, pos);
}
