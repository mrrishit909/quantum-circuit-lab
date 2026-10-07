// View states as deterministic machines (packages/motion). The store asks which view follows an event; the scene animates toward it.
import { transition, type MachineDef } from "@quantum/motion";

export type View = "intro0" | "intro1" | "intro2" | "intro3" | "lab";
export type JourneyEvent = { type: "CHAPTER"; n: number } | { type: "ENTER" } | { type: "INTRO" };
const intro = (n: number): View => (["intro0", "intro1", "intro2", "intro3"] as const)[Math.max(0, Math.min(3, n))];
const introState = { on: { CHAPTER: (e: { n: number }) => intro(e.n), ENTER: "lab" as View } };
export const journey: MachineDef<View, JourneyEvent> = {
  initial: "intro0",
  states: { intro0: introState, intro1: introState, intro2: introState, intro3: introState, lab: { on: { INTRO: "intro0" } } },
};
export const next = (v: View, e: JourneyEvent) => transition(journey, v, e);
export const isIntro = (v: View) => v.startsWith("intro");

/** Measurement collapse: a short fixed script on its own clock. */
export type Collapse = "idle" | "collapsing" | "collapsed";
export const COLLAPSE_MS = 900;

/** The intro's own tiny circuits: the scroll position inside a chapter drives the gate fraction. */
export const INTRO_CIRCUITS = [
  "1_h0",          // one qubit: H rotates |0> to the equator
  "2_h0_cx0.1",    // two qubits: H then CNOT entangles them
  "2_h0_cx0.1",    // measurement of the Bell pair
  "4_h0_cx0.1_cx1.2_cx2.3", // GHZ on four qubits
];
