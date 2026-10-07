"use client";
import { useEffect, useState } from "react";
import type { Snapshot } from "@quantum/telemetry";
import { telemetry } from "../runtime.ts";
import { useApp, worker } from "../store.ts";
import type { BenchRow } from "../worker/protocol.ts";
import { ms, n } from "./fmt.ts";

export default function Hud() {
  const on = useApp((s) => s.hud);
  const engine = useApp((s) => s.engine);
  const [s, setS] = useState<Snapshot>(telemetry.s);
  const [bench, setBench] = useState<BenchRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { const off = telemetry.subscribe(setS); return () => { off(); }; }, []);
  if (!on) return null;
  const r = s.render;
  const rows: [string, string][] = [
    ["FPS", `${s.fps} (p95 frame ${s.frameP95Ms} ms)`], ["Dropped frames", n(s.droppedFrames)], ["Long tasks", n(s.longTasks)],
    ["LCP / INP / CLS", `${s.lcpMs ?? "–"} ms / ${s.inpMs ?? "–"} ms / ${s.cls ?? "–"}`],
    ["Scene load", `${s.sceneLoadMs ?? "–"} ms`], ["Shader compile", `${s.shaderCompileMs ?? "–"} ms`],
    ["Draw calls / triangles", r ? `${r.calls} / ${n(r.triangles)}` : "–"],
    ["GPU geometries / textures / programs", r ? `${r.geometries} / ${r.textures} / ${r.programs}` : "–"],
    ["Qubits drawn", n(s.objects)], ["Kernel", engine ? (engine.wasm ? `Rust/WASM (loaded in ${ms(engine.ms)})` : "TypeScript (WASM failed)") : "–"], ["GPU context lost", String(s.contextLost)],
  ];
  return (
    <aside className="hud" aria-label="Telemetry">
      <table><tbody>{rows.map(([a, b]) => <tr key={a}><th scope="row">{a}</th><td>{b}</td></tr>)}</tbody></table>
      <button disabled={busy} onClick={async () => { setBusy(true); const m = await worker!.call<"bench">({ type: "bench", sizes: [12, 14, 16, 18, 20] }); setBench(m.rows); setBusy(false); }}>{busy ? "Benchmarking…" : "Benchmark the kernels (12–20 qubits)"}</button>
      {bench ? <table className="bench"><caption>One layer: H on every qubit + CNOT chain</caption><thead><tr><th scope="col">Qubits</th><th scope="col">TypeScript</th><th scope="col">Rust/WASM</th></tr></thead>
        <tbody>{bench.map((b) => <tr key={b.qubits}><td>{b.qubits}</td><td>{ms(b.tsMs)}</td><td>{Number.isNaN(b.wasmMs) ? "–" : ms(b.wasmMs)}</td></tr>)}</tbody></table> : null}
    </aside>
  );
}
