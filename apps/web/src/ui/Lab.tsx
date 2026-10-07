"use client";
// The lab: gate palette, circuit grid (drag and drop or keyboard), step controls, live state readout, shots and noise, mock hardware.
import { useEffect, useMemo, useRef, useState } from "react";
import { TEMPLATES, arity, bloch, negativity, toQasm, type Gate } from "@quantum/domain";
import {
  get, goStep, loadTemplate, measureOnce, place, removeAt, runShots, save, set, setBackendOnline, setQubits, share, submitHardware, useApp,
} from "../store.ts";
import { view } from "../scene/Scene.tsx";
import { ket, ms, n, pct, phase, phaseColour } from "./fmt.ts";

const PALETTE: { gate: Gate; key: string; label: string; title: string }[] = [
  { gate: "H", key: "h", label: "H", title: "Hadamard" }, { gate: "X", key: "x", label: "X", title: "Pauli X (NOT)" }, { gate: "Y", key: "y", label: "Y", title: "Pauli Y" },
  { gate: "Z", key: "z", label: "Z", title: "Pauli Z" }, { gate: "S", key: "s", label: "S", title: "Phase S (√Z)" }, { gate: "T", key: "t", label: "T", title: "T (fourth root of Z)" },
  { gate: "RY", key: "r", label: "RY", title: "Rotation about y (angle editable)" }, { gate: "CNOT", key: "c", label: "CX", title: "CNOT: choose control, then target" },
  { gate: "CZ", key: "v", label: "CZ", title: "Controlled Z" }, { gate: "SWAP", key: "w", label: "SW", title: "SWAP" }, { gate: "CCX", key: "o", label: "CCX", title: "Toffoli: two controls, then target" },
];

export function TopBar() {
  const s = { list: useApp((x) => x.listView), reduced: useApp((x) => x.reduced), paused: useApp((x) => x.motionPaused), hud: useApp((x) => x.hud), online: useApp((x) => x.backendOnline), tpl: useApp((x) => x.templateId), engine: useApp((x) => x.engine) };
  const [ops, setOps] = useState(false);
  return (
    <header className="topbar">
      <div className="brand"><b>QUANTUM</b><span className="badge" title="Simulators in your browser; the hardware backend is a mock">SIMULATED</span>
        <span className="pill" title={s.engine?.error}>{s.engine ? (s.engine.wasm ? "Rust/WASM kernel" : "TypeScript kernel") : "loading kernel…"}</span></div>
      <label className="tpl">Template <select value={s.tpl ?? ""} onChange={(e) => loadTemplate(e.target.value)} aria-label="Load a template">
        <option value="" disabled>custom circuit</option>{TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      <nav aria-label="View controls">
        <button onClick={() => set({ palette: true })} aria-keyshortcuts="Control+K Meta+K">Commands <kbd>⌘K</kbd></button>
        <button aria-pressed={s.list} onClick={() => set({ listView: !s.list })} aria-keyshortcuts="L">List view</button>
        <button aria-pressed={s.reduced} onClick={() => set({ reduced: !s.reduced })} aria-keyshortcuts="M">Reduced motion</button>
        <button aria-pressed={s.paused} onClick={() => set({ motionPaused: !s.paused, playing: false })}>{s.paused ? "Resume motion" : "Pause motion"}</button>
        <button aria-pressed={s.hud} onClick={() => set({ hud: !s.hud })}>Telemetry</button>
        <button onClick={() => set({ help: true })} aria-keyshortcuts="?">Keys</button>
        <div className="menu">
          <button aria-expanded={ops} onClick={() => setOps(!ops)}>Failure lab ▾</button>
          {ops ? (
            <div className="menu-pop" role="menu">
              <button role="menuitem" onClick={() => { setOps(false); setBackendOnline(!s.online); }}>{s.online ? "Take Linden-5 offline" : "Bring Linden-5 back online"}</button>
              <button role="menuitem" onClick={() => { setOps(false); document.querySelector<HTMLCanvasElement>(".bloch canvas")?.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext(); }}>Lose the GPU context</button>
            </div>
          ) : null}
        </div>
      </nav>
    </header>
  );
}

export function Palette() {
  const pending = useApp((s) => s.pending);
  return (
    <div className="palette" role="toolbar" aria-label="Gates (drag onto the grid, or focus a cell and press the key)">
      {PALETTE.map((p) => (
        <button key={p.gate} draggable className={`gate g-${p.gate}`} title={`${p.title} (key ${p.key.toUpperCase()})`} aria-label={`${p.title}, key ${p.key.toUpperCase()}`}
          onDragStart={(e) => { e.dataTransfer.setData("text/gate", p.gate); e.dataTransfer.effectAllowed = "copy"; }}
          onClick={() => { const f = get().focus; place(p.gate, f.q, f.s); }}>{p.label}</button>
      ))}
      {pending ? <span className="pending" role="status">{pending.gate}: choose {arity(pending.gate) - pending.qubits.length} more qubit{arity(pending.gate) - pending.qubits.length > 1 ? "s" : ""} in step {pending.s + 1} <button onClick={() => set({ pending: null })}>Cancel</button></span> : null}
    </div>
  );
}

const sym = (g: Gate, role: "ctl" | "tgt" | "one") => (role === "ctl" ? (g === "SWAP" ? "×" : "●") : role === "tgt" ? (g === "CNOT" || g === "CCX" ? "⊕" : g === "CZ" ? "●" : "×") : g === "Sdg" ? "S†" : g === "Tdg" ? "T†" : g);

export function Grid() {
  const c = useApp((s) => s.circuit);
  const step = useApp((s) => s.step);
  const focus = useApp((s) => s.focus);
  const pending = useApp((s) => s.pending);
  const cols = Math.max(c.steps.length + 1, 6);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLElement>(`[data-cell="${focus.q}-${focus.s}"]`)?.focus({ preventScroll: true }); }, [focus]);
  const cell = (q: number, s: number) => {
    const op = c.steps[s]?.find((o) => o.qubits.includes(q));
    if (!op) return null;
    const a = arity(op.gate), idx = op.qubits.indexOf(q);
    const role = a === 1 ? "one" : op.gate === "SWAP" ? "ctl" : idx < a - 1 ? "ctl" : "tgt";
    return { op, role: role as "ctl" | "tgt" | "one", span: a > 1 ? [Math.min(...op.qubits), Math.max(...op.qubits)] : null };
  };
  const onKey = (e: React.KeyboardEvent, q: number, s: number) => {
    const mv = (dq: number, ds: number) => { e.preventDefault(); set({ focus: { q: Math.max(0, Math.min(c.qubits - 1, q + dq)), s: Math.max(0, Math.min(cols - 1, s + ds)) } }); };
    if (e.key === "ArrowUp") return mv(-1, 0);
    if (e.key === "ArrowDown") return mv(1, 0);
    if (e.key === "ArrowLeft") return mv(0, -1);
    if (e.key === "ArrowRight") return mv(0, 1);
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); return removeAt(q, s); }
    const p = PALETTE.find((x) => x.key === e.key.toLowerCase());
    if (p && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); place(p.gate, q, s); }
  };
  return (
    <div className="grid-wrap">
      <div className="qubits-ctl">
        <button onClick={() => setQubits(c.qubits - 1)} disabled={c.qubits <= 1} aria-label="Remove a qubit">−</button>
        <span>{c.qubits} qubit{c.qubits > 1 ? "s" : ""}</span>
        <button onClick={() => setQubits(c.qubits + 1)} disabled={c.qubits >= 8} aria-label="Add a qubit">+</button>
      </div>
      <div className="grid" ref={ref} role="grid" aria-label={`Circuit: ${c.qubits} qubits, ${c.steps.length} steps. Arrow keys move, gate keys place, Delete removes.`} style={{ gridTemplateColumns: `3.2rem repeat(${cols}, 3.2rem)` }}>
        <div role="row" className="grid-row head">
          <span role="columnheader" />
          {Array.from({ length: cols }, (_, s) => <span key={s} role="columnheader" className={s === step - 1 ? "now" : ""}>{s + 1}</span>)}
        </div>
        {Array.from({ length: c.qubits }, (_, q) => (
          <div role="row" className="grid-row" key={q}>
            <span role="rowheader" className="qlabel">q{q} <small>|0⟩</small></span>
            {Array.from({ length: cols }, (_, s) => {
              const x = cell(q, s);
              const inSpan = !x && c.steps[s]?.some((o) => o.qubits.length > 1 && q > Math.min(...o.qubits) && q < Math.max(...o.qubits));
              const isPending = pending && pending.s === s && pending.qubits.includes(q);
              const label = `q${q}, step ${s + 1}${x ? `: ${x.op.gate}${x.op.qubits.length > 1 ? ` ${x.role === "ctl" ? "control" : "target"} (${x.op.qubits.map((v) => `q${v}`).join(", ")})` : ""}${x.op.theta !== undefined ? `, angle ${x.op.theta.toFixed(2)}` : ""}` : ", empty"}`;
              return (
                <button key={s} role="gridcell" data-cell={`${q}-${s}`} tabIndex={focus.q === q && focus.s === s ? 0 : -1} aria-label={label}
                  className={`cell ${x ? `has g-${x.op.gate} ${x.role}` : ""} ${inSpan ? "span" : ""} ${x?.span && q !== x.span[1] ? "wire-down" : ""} ${s === step - 1 ? "now" : ""} ${isPending ? "pending" : ""}`}
                  onFocus={() => set({ focus: { q, s } })} onKeyDown={(e) => onKey(e, q, s)}
                  onClick={() => { set({ focus: { q, s } }); if (get().pending) place(get().pending!.gate, q, s); }}
                  onDoubleClick={() => removeAt(q, s)}
                  onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
                  onDrop={(e) => { e.preventDefault(); const g = e.dataTransfer.getData("text/gate") as Gate; if (g) place(g, q, s); }}>
                  {x ? sym(x.op.gate, x.role) : ""}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <AngleEditor />
    </div>
  );
}

function AngleEditor() {
  const c = useApp((s) => s.circuit), f = useApp((s) => s.focus);
  const op = c.steps[f.s]?.find((o) => o.qubits.includes(f.q) && o.theta !== undefined);
  if (!op) return null;
  return (
    <label className="angle">Angle of {op.gate} on q{f.q}, step {f.s + 1}: {(op.theta! / Math.PI).toFixed(2)}π
      <input type="range" min={-Math.PI} max={Math.PI} step={Math.PI / 32} value={op.theta} aria-label="Rotation angle"
        onChange={(e) => place(op.gate, f.q, f.s, +e.target.value)} />
    </label>
  );
}

export function StepBar() {
  const c = useApp((s) => s.circuit), step = useApp((s) => s.step), playing = useApp((s) => s.playing);
  return (
    <div className="stepbar" aria-label="Step through the circuit">
      <button onClick={() => goStep(0)} aria-label="Back to the start" disabled={step === 0}>⏮</button>
      <button onClick={() => goStep(step - 1)} aria-label="Step back" aria-keyshortcuts="ArrowLeft" disabled={step === 0}>◀</button>
      <button onClick={() => set({ playing: !playing, motionPaused: false })} aria-keyshortcuts="Space">{playing ? "Pause" : "Play"}</button>
      <button onClick={() => goStep(step + 1)} aria-label="Step forward" aria-keyshortcuts="ArrowRight" disabled={step >= c.steps.length}>▶</button>
      <button onClick={() => goStep(c.steps.length)} aria-label="Go to the end" disabled={step >= c.steps.length}>⏭</button>
      <input type="range" min={0} max={c.steps.length} value={step} onChange={(e) => goStep(+e.target.value)} aria-label="Circuit step" aria-valuetext={`step ${step} of ${c.steps.length}`} />
      <output aria-live="off">step {step} / {c.steps.length}</output>
    </div>
  );
}

/** Live readout of the drawn state: per-qubit Bloch vectors, pairwise entanglement, amplitudes (updates ~8 times a second). */
export function StatePanel() {
  const [, tick] = useState(0);
  useEffect(() => { const iv = setInterval(() => tick((k) => k + 1), 125); return () => clearInterval(iv); }, []);
  const st = view.state, nq = view.n;
  const amps = useMemo(() => (st ? Array.from(st.re, (re, i) => ({ i, re, im: st.im[i], p: re * re + st.im[i] * st.im[i] })) : []), [st]);
  if (!st) return <section className="panel state"><p className="muted">Computing…</p></section>;
  const show = amps.length <= 64 ? amps : amps.filter((a) => a.p > 1e-6).slice(0, 64);
  return (
    <section className="panel state" aria-label="State">
      <h2>State <small>at step {view.pos.toFixed(view.pos % 1 ? 2 : 0)}</small></h2>
      <div className="qubit-read">
        {Array.from({ length: nq }, (_, q) => { const b = view.bloch[q] ?? bloch(st, q); const r = Math.hypot(...b); return (
          <div key={q} className="qr"><b>q{q}</b> <span title="Bloch vector x, y, z">({b.map((v) => v.toFixed(2)).join(", ")})</span> <span className="len">|r| {r.toFixed(2)}{r < 0.98 ? " · mixed" : " · pure"}</span></div>
        ); })}
      </div>
      {nq > 1 ? <p className="ent">Entangled pairs: {view.neg.filter((e) => e.v > 0.005).map((e) => `q${e.a}–q${e.b} ${e.v.toFixed(2)}`).join(", ") || "none"} <small>(negativity, 0.5 = Bell pair)</small></p> : null}
      <svg className="amps" viewBox={`0 0 ${show.length * 10} 60`} preserveAspectRatio="none" role="img" aria-label="Amplitudes: bar height is probability, colour is phase">
        {show.map((a, k) => <rect key={a.i} x={k * 10 + 1} width={8} y={60 - a.p * 58} height={Math.max(0.5, a.p * 58)} fill={a.p > 1e-9 ? phaseColour(a.re, a.im) : "#223"} />)}
      </svg>
      <div className="amp-labels" aria-hidden>{show.length <= 16 ? show.map((a) => <span key={a.i}>{a.i.toString(2).padStart(nq, "0")}</span>) : null}</div>
      <p className="muted small">Bars: probability of each basis state |q{nq - 1}…q0⟩; colour is the amplitude's phase.</p>
    </section>
  );
}

function Histogram({ series, n: nq, label }: { series: { name: string; data: Record<string, number>; total: number; cls: string }[]; n: number; label: string }) {
  const keys = Array.from({ length: 1 << nq }, (_, i) => i.toString(2).padStart(nq, "0"));
  const shown = keys.length <= 32 ? keys : keys.filter((k) => series.some((s) => (s.data[k] ?? 0) > 0)).slice(0, 32);
  const w = 100 / shown.length;
  const max = Math.max(0.05, ...series.flatMap((s) => shown.map((k) => (s.data[k] ?? 0) / s.total)));
  return (
    <figure className="hist">
      <svg viewBox="0 0 100 50" preserveAspectRatio="none" role="img" aria-label={label}>
        {shown.map((k, i) => series.map((s, j) => { const v = (s.data[k] ?? 0) / s.total; const bw = (w * 0.8) / series.length; return <rect key={`${k}${j}`} className={s.cls} x={i * w + w * 0.1 + j * bw} width={bw} y={50 - (v / max) * 48} height={(v / max) * 48} />; }))}
      </svg>
      <div className="hist-x" aria-hidden>{shown.length <= 16 ? shown.map((k) => <span key={k} style={{ width: `${w}%` }}>{k}</span>) : null}</div>
      <figcaption>{series.map((s) => <span key={s.name} className={`lg ${s.cls}`}>{s.name}</span>)}</figcaption>
    </figure>
  );
}

export function Results() {
  const c = useApp((s) => s.circuit), r = useApp((s) => s.results), running = useApp((s) => s.running), shots = useApp((s) => s.shots);
  const noiseOn = useApp((s) => s.noiseOn), noise = useApp((s) => s.noise), collapse = useApp((s) => s.collapse);
  const field = (k: keyof typeof noise, label: string, max: number) => (
    <label>{label} <input type="range" min={0} max={max} step={max / 100} value={noise[k]} onChange={(e) => set({ noise: { ...get().noise, [k]: +e.target.value }, results: null })} aria-valuetext={pct(noise[k])} /> <output>{pct(noise[k])}</output></label>
  );
  return (
    <section className="panel results" aria-label="Measurement">
      <h2>Measure</h2>
      <div className="row">
        <label>Shots <select value={shots} onChange={(e) => set({ shots: +e.target.value, results: null })}>{[100, 1000, 10000].map((v) => <option key={v} value={v}>{n(v)}</option>)}</select></label>
        <button className="primary" onClick={() => runShots()} disabled={running}>{running ? "Running…" : `Run ${n(shots)} shots`}</button>
        <button onClick={() => measureOnce()}>Measure once</button>
      </div>
      {collapse.outcome ? <p className="collapse" role="status">{collapse.phase === "collapsing" ? "Collapsing…" : <>Measured <b>{ket(collapse.outcome)}</b>: the arrows jump to the poles of the outcome.</>}</p> : null}
      <fieldset className="noise">
        <legend><label><input type="checkbox" checked={noiseOn} onChange={(e) => set({ noiseOn: e.target.checked, results: null })} /> Noise (exact density matrix, up to 10 qubits)</label></legend>
        {noiseOn ? <>{field("depol1", "Depolarizing, 1-qubit gates", 0.1)}{field("depol2", "Depolarizing, 2-qubit gates", 0.2)}{field("damping", "Amplitude damping per step", 0.1)}{field("readout", "Readout error", 0.1)}</> : null}
      </fieldset>
      {r ? (
        <>
          <Histogram n={c.qubits} label="Histogram of outcomes"
            series={[{ name: "ideal probability", data: r.ideal, total: 1, cls: "s-ideal" }, { name: `${n(r.shots)} ideal shots`, data: r.counts, total: r.shots, cls: "s-shots" },
              ...(r.noisy ? [{ name: "noisy probability", data: r.noisy, total: 1, cls: "s-noisy" }, { name: `${n(r.shots)} noisy shots`, data: r.noisyCounts!, total: r.shots, cls: "s-ncounts" }] : [])]} />
          <p className="muted small">{r.engine} · {ms(r.ms)}{r.tvdIdealNoisy !== undefined ? <> · noise moved the distribution by <b>{pct(r.tvdIdealNoisy)}</b> (total variation distance)</> : null}</p>
        </>
      ) : <p className="muted">Run shots to see the histogram.</p>}
      <Hardware />
      <ShareSave />
      <details><summary>OpenQASM 2</summary><pre className="qasm">{toQasm(c)}</pre></details>
    </section>
  );
}

function Hardware() {
  const job = useApp((s) => s.job), online = useApp((s) => s.backendOnline), c = useApp((s) => s.circuit), r = useApp((s) => s.results);
  const too = c.qubits > 5;
  return (
    <div className="hw" aria-label="Mock hardware">
      <h3>Linden-5 <small>mock 5-qubit backend, linear coupling 0–1–2–3–4, invented calibration</small></h3>
      <p className={`pill ${online ? "ok" : "warn"}`} role="status">{online ? "● online" : "▲ offline"}</p>
      <button onClick={() => submitHardware()} disabled={too || (job !== null && job.status !== "completed" && job.status !== "failed")}>{too ? "Needs 5 qubits or fewer" : "Submit to Linden-5"}</button>
      {job ? (
        <div className="job" role="status" aria-live="polite">
          <p>Job {job.id.slice(0, 8)}: <b>{job.status}</b>{job.status === "queued" ? ` · ${job.position} ahead · about ${job.etaS} s` : job.status === "running" ? ` · about ${job.etaS} s` : ""}{job.message ? ` · ${job.message}` : ""}</p>
          {job.status === "queued" || job.status === "running" ? <progress /> : null}
          {job.result ? (
            <>
              <p className="small">Transpiled: {job.result.swaps} SWAP{job.result.swaps === 1 ? "" : "s"} inserted, {job.result.twoQubitGates} two-qubit gates, depth {job.result.depth}.</p>
              <Histogram n={c.qubits} label="Hardware histogram" series={[{ name: "ideal", data: r?.ideal ?? {}, total: 1, cls: "s-ideal" }, { name: "Linden-5 shots", data: job.result.counts, total: Object.values(job.result.counts).reduce((a, b) => a + b, 0), cls: "s-hw" }]} />
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ShareSave() {
  const saved = useApp((s) => s.saved), url = useApp((s) => s.shareUrl);
  return (
    <div className="row share">
      <button onClick={() => save()}>{saved ? `Save (v${saved.version + 1})` : "Save"}</button>
      <button onClick={() => share()}>Share link</button>
      {url ? <input readOnly value={url} aria-label="Share link" onFocus={(e) => e.target.select()} /> : null}
    </div>
  );
}

export function Inspector() {
  const c = useApp((s) => s.circuit), f = useApp((s) => s.focus), step = useApp((s) => s.step);
  const op = c.steps[f.s]?.find((o) => o.qubits.includes(f.q));
  const st = view.state;
  return (
    <p className="inspector muted small" aria-live="polite">
      Focused: q{f.q}, step {f.s + 1}{op ? ` · ${op.gate} on ${op.qubits.map((q) => `q${q}`).join(", ")}` : " · empty"}. Showing the state after step {step}.
      {st && c.qubits >= 2 ? ` q0–q1 negativity ${negativity(st, 0, 1).toFixed(2)}.` : ""}
    </p>
  );
}
