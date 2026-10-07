"use client";
import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import { prefersReducedMotion } from "@quantum/motion";
import { TEMPLATES } from "@quantum/domain";
import { boot, get, goStep, loadTemplate, runShots, send, set, setCircuit, useApp } from "./store.ts";
import { readLink, writeLink } from "./url.ts";
import { isIntro } from "./journey.ts";
import { telemetry } from "./runtime.ts";
import Intro from "./ui/Intro.tsx";
import { Grid, Inspector, Palette as GatePalette, Results, StatePanel, StepBar, TopBar } from "./ui/Lab.tsx";
import { Help, Palette } from "./ui/Dialogs.tsx";
import ListView from "./ui/ListView.tsx";
import Hud from "./ui/Hud.tsx";

const Scene = dynamic(() => import("./scene/Scene.tsx"), { ssr: false });

function hasWebGL() {
  try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; }
}

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t?.tagName === "INPUT" || t?.tagName === "SELECT" || t?.closest?.("dialog")) return;
      const s = get();
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || e.key === "/") { e.preventDefault(); set({ palette: true }); return; }
      if (isIntro(s.view) || e.altKey || e.metaKey || e.ctrlKey) return;
      const inGrid = !!t?.closest?.(".grid");
      switch (e.key) {
        case " ": e.preventDefault(); set({ playing: !s.playing, motionPaused: false }); break;
        case "[": goStep(s.step - 1); break;
        case "]": goStep(s.step + 1); break;
        case "Enter": if (!inGrid && t?.tagName !== "BUTTON") runShots(); break;
        case "l": case "L": if (!inGrid) set({ listView: !s.listView }); break;
        case "m": case "M": if (!inGrid) set({ reduced: !s.reduced }); break;
        case "p": case "P": if (!inGrid) set({ motionPaused: !s.motionPaused, playing: false }); break;
        case "?": set({ help: true }); break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Restore circuit, step, noise and view from the URL, then keep the URL in step with the state. */
function useDeepLink() {
  const ready = useApp((s) => s.states !== null);
  const applied = useRef(false);
  useEffect(() => {
    if (!ready || applied.current) return;
    applied.current = true;
    const l = readLink(location.search);
    if (l.rm) set({ reduced: true });
    if (l.view) set({ listView: true });
    if (l.noise) set({ noise: l.noise, noiseOn: true });
    if (l.shots) set({ shots: l.shots });
    if (l.tpl && TEMPLATES.some((t) => t.id === l.tpl)) loadTemplate(l.tpl);
    if (l.c) setCircuit(l.c, TEMPLATES.find((t) => JSON.stringify(t.circuit) === JSON.stringify(l.c))?.id ?? null, l.s ?? 0);
    else if (l.s !== undefined) goStep(l.s);
    if (l.c || l.tpl || l.enter) send({ type: "ENTER" });
    if (l.run) setTimeout(() => runShots(), 300);
    let last = "";
    setInterval(() => {
      const s = get();
      if (isIntro(s.view)) return;
      const link = writeLink({ c: s.circuit, s: s.step, noise: s.noiseOn ? s.noise : undefined, shots: s.shots !== 1000 ? s.shots : undefined, view: s.listView ? "list" : undefined, rm: s.reduced || undefined });
      if (link !== last) { last = link; history.replaceState(null, "", link); }
    }, 400);
  }, [ready]);
}

export default function App() {
  const view = useApp((s) => s.view), listView = useApp((s) => s.listView), webgl = useApp((s) => s.webgl);
  const announce = useApp((s) => s.announce), reduced = useApp((s) => s.reduced), error = useApp((s) => s.error);
  useKeyboard();
  useDeepLink();
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    set({ reduced: prefersReducedMotion() || readLink(location.search).rm === true, webgl: hasWebGL() ? "ok" : "unsupported" });
    const onChange = () => set({ reduced: mq.matches });
    mq.addEventListener("change", onChange);
    telemetry.start();
    boot();
    // read-only handle for the e2e tests and the demo recorder
    (window as unknown as { __quantum: unknown }).__quantum = { state: get, telemetry: () => telemetry.s };
    (window as unknown as { __quantumTest: unknown }).__quantumTest = { blank: (n: number) => setCircuit({ qubits: n, steps: [] }, null, 0) };
    return () => mq.removeEventListener("change", onChange);
  }, []);
  useEffect(() => { document.documentElement.dataset.reduced = reduced ? "1" : "0"; }, [reduced]);
  const intro = isIntro(view);
  const show3d = !listView && webgl === "ok";
  return (
    <div className={`app view-${view} ${intro ? "is-intro" : "is-lab"}`}>
      <a className="skip" href="#lab">Skip to the circuit</a>
      {webgl !== "unsupported" ? <div className="scene-wrap" aria-hidden style={{ visibility: show3d || intro ? "visible" : "hidden" }}><Scene /></div> : null}
      <div className="sr-only" role="status" aria-live="polite">{announce}</div>
      <Intro />
      {!intro ? (
        <>
          <TopBar />
          {error ? <div className="banner warn" role="alert">{error} <button onClick={() => set({ error: null })}>Dismiss</button></div> : null}
          <div id="lab" className="lab">
            <div className="left">
              {listView || webgl !== "ok" ? <ListView /> : null}
              <GatePalette />
              <Grid />
              <StepBar />
              <Inspector />
            </div>
            <div className="right">
              <StatePanel />
              <Results />
            </div>
          </div>
          <Hud />
        </>
      ) : null}
      <Palette />
      <Help />
    </div>
  );
}
