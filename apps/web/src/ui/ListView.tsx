"use client";
// Text-and-table alternative to the 3D view: the circuit as a list, every amplitude with its phase, Bloch vectors and entanglement.
import { useEffect, useState } from "react";
import { bitstring, bloch, negativity } from "@quantum/domain";
import { useApp } from "../store.ts";
import { phase } from "./fmt.ts";

export default function ListView() {
  const c = useApp((s) => s.circuit), step = useApp((s) => s.step), states = useApp((s) => s.states), webgl = useApp((s) => s.webgl);
  const [, tick] = useState(0);
  useEffect(() => { const iv = setInterval(() => tick((k) => k + 1), 500); return () => clearInterval(iv); }, []);
  const st = states?.[Math.min(step, (states?.length ?? 1) - 1)];
  return (
    <main className="listview" aria-label="List view">
      {webgl !== "ok" ? <p className="banner warn" role="status">{webgl === "lost" ? "The GPU context was lost. The spheres come back when the browser restores it; everything is available here meanwhile." : "This browser has no WebGL, so the lab runs as tables."}</p> : null}
      <h2>Circuit <small>{c.qubits} qubits, {c.steps.length} steps; showing the state after step {step}</small></h2>
      <ol className="steps-list">{c.steps.map((st2, k) => <li key={k} aria-current={k === step - 1}>{st2.length ? st2.map((o) => `${o.gate}${o.theta !== undefined ? `(${o.theta.toFixed(3)})` : ""} on ${o.qubits.map((q) => `q${q}`).join(o.gate === "SWAP" ? " ↔ " : " → ")}`).join("; ") : "(empty)"}</li>)}</ol>
      {st ? (
        <>
          <h2>Qubits</h2>
          <div className="table-wrap"><table><caption>Bloch vector of each qubit's reduced state (length 1 = pure)</caption>
            <thead><tr><th scope="col">Qubit</th><th scope="col">x</th><th scope="col">y</th><th scope="col">z</th><th scope="col">|r|</th></tr></thead>
            <tbody>{Array.from({ length: c.qubits }, (_, q) => { const b = bloch(st, q); return <tr key={q}><th scope="row">q{q}</th>{b.map((v, i) => <td key={i}>{v.toFixed(3)}</td>)}<td>{Math.hypot(...b).toFixed(3)}</td></tr>; })}</tbody></table></div>
          {c.qubits > 1 && c.qubits <= 8 ? (
            <div className="table-wrap"><table><caption>Pairwise entanglement (negativity; 0.5 = Bell pair, 0 = not entangled with each other)</caption>
              <thead><tr><th scope="col">Pair</th><th scope="col">Negativity</th></tr></thead>
              <tbody>{Array.from({ length: c.qubits }, (_, a) => Array.from({ length: c.qubits - a - 1 }, (_, k) => { const b = a + k + 1; return <tr key={`${a}${b}`}><th scope="row">q{a}–q{b}</th><td>{negativity(st, a, b).toFixed(3)}</td></tr>; })).flat()}</tbody></table></div>
          ) : null}
          <h2>Amplitudes</h2>
          <div className="table-wrap"><table><caption>Basis states with probability above 10⁻⁹ (bitstring q{c.qubits - 1}…q0)</caption>
            <thead><tr><th scope="col">State</th><th scope="col">Amplitude</th><th scope="col">Probability</th><th scope="col">Phase</th></tr></thead>
            <tbody>{Array.from(st.re, (re, i) => ({ i, re, im: st.im[i] })).filter((a) => a.re * a.re + a.im * a.im > 1e-9).slice(0, 256).map((a) => (
              <tr key={a.i}><th scope="row">|{bitstring(a.i, c.qubits)}⟩</th><td>{a.re.toFixed(4)} {a.im < 0 ? "−" : "+"} {Math.abs(a.im).toFixed(4)}i</td><td>{(a.re * a.re + a.im * a.im).toFixed(4)}</td><td>{phase(a.re, a.im)}</td></tr>
            ))}</tbody></table></div>
        </>
      ) : <p>Computing…</p>}
    </main>
  );
}
