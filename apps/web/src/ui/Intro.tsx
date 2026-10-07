"use client";
// The public story, scrolled over the live Bloch spheres: one qubit, two entangled qubits, measurement, many qubits.
import { useEffect, useRef } from "react";
import { get, send, useApp, loadTemplate } from "../store.ts";
import { introScroll } from "../runtime.ts";

// state-vector memory (16 bytes per amplitude) and the measured layer times from docs/benchmark.json
const MEM = [8, 12, 16, 20, 24].map((q) => ({ q, mib: ((1 << q) * 16) / 2 ** 20 }));

export default function Intro() {
  const ref = useRef<HTMLDivElement>(null);
  const view = useApp((s) => s.view);
  const reduced = useApp((s) => s.reduced);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      // chapters are one viewport tall: f is the scroll position in chapters (0..3), the chapter is the nearest one
      const h = el.querySelector<HTMLElement>("[data-chapter]")?.offsetHeight || el.clientHeight;
      introScroll.f = Math.max(0, Math.min(3, el.scrollTop / h));
      const ch = Math.min(3, Math.round(introScroll.f));
      if (get().view !== `intro${ch}`) send({ type: "CHAPTER", n: ch });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => el.removeEventListener("scroll", onScroll);
  }, []);
  const go = (k: number) => ref.current?.querySelectorAll<HTMLElement>("[data-chapter]")[k]?.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
  return (
    <div className="intro" ref={ref} aria-label="Introduction" hidden={!view.startsWith("intro")}>
      <section data-chapter="0" className="chapter">
        <p className="kicker">QUANTUM · a visual circuit lab</p>
        <h1>A qubit is a point on a sphere.</h1>
        <p>|0⟩ is the north pole and |1⟩ the south. As you scroll, a Hadamard gate turns the arrow from |0⟩ down to the equator. The arrow moves along the real path of the rotation (the state at every scroll position is H<sup>t</sup>|0⟩), not along a blend of start and end.</p>
        <p className="badge-line"><span className="badge">SIMULATED</span> Every result here comes from simulators running in your browser; the "hardware" is a mock backend.</p>
        <button className="ghost" onClick={() => go(1)}>Start</button>
      </section>
      <section data-chapter="1" className="chapter">
        <h2>Two qubits, one state.</h2>
        <p>H on q0, then a CNOT. During the CNOT both arrows shrink toward the centre: neither qubit has a state of its own any more. The violet arc between them is their entanglement (negativity), growing from 0 to 0.5 as the gate completes.</p>
      </section>
      <section data-chapter="2" className="chapter">
        <h2>Measuring picks one answer.</h2>
        <p>This Bell pair gives 00 or 11, half the time each, never 01 or 10. One measurement collapses it to one of them; a histogram of 1,000 shots shows the distribution. In the lab you can do both, and add noise to see the never-outcomes appear.</p>
      </section>
      <section data-chapter="3" className="chapter">
        <h2>Every qubit doubles the work.</h2>
        <p>Four qubits in a GHZ state: every arrow sits at the centre, yet no pair is entangled on its own, so no arcs. The whole state needs 2<sup>n</sup> amplitudes:</p>
        <table className="mem"><thead><tr><th scope="col">Qubits</th><th scope="col">State-vector memory</th></tr></thead>
          <tbody>{MEM.map((r) => <tr key={r.q}><td>{r.q}</td><td>{r.mib < 1 ? `${(r.mib * 1024).toFixed(0)} KiB` : `${r.mib} MiB`}</td></tr>)}</tbody></table>
        <p>The lab runs its state vector in Rust compiled to WebAssembly inside a Web Worker, and switches to a stabilizer simulator for large Clifford circuits.</p>
        <div className="cta">
          <button className="primary" onClick={() => send({ type: "ENTER" })}>Open the lab</button>
          <button className="ghost" onClick={() => { loadTemplate("grover3"); send({ type: "ENTER" }); }}>Start with Grover search</button>
        </div>
      </section>
    </div>
  );
}
