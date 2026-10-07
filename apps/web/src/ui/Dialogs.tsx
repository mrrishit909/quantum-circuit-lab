"use client";
// Command palette and keyboard help. Native <dialog> for focus trapping and Escape.
import { useEffect, useMemo, useRef, useState } from "react";
import { TEMPLATES } from "@quantum/domain";
import { get, goStep, loadTemplate, measureOnce, runShots, set, setBackendOnline, share, submitHardware, useApp } from "../store.ts";

function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    const c = () => onClose();
    d.addEventListener("close", c);
    return () => d.removeEventListener("close", c);
  }, [open, onClose]);
  return ref;
}

export function Palette() {
  const open = useApp((s) => s.palette);
  const close = useMemo(() => () => set({ palette: false }), []);
  const ref = useDialog(open, close);
  const [q, setQ] = useState("");
  const [k, setK] = useState(0);
  const items = useMemo(() => {
    const t = q.trim().toLowerCase();
    return [
      ...TEMPLATES.map((x) => ({ label: `Load ${x.name}: ${x.summary}`, run: () => loadTemplate(x.id) })),
      { label: "Run shots", run: () => runShots() },
      { label: "Measure once", run: () => measureOnce() },
      { label: "Toggle noise", run: () => set((s) => ({ noiseOn: !s.noiseOn, results: null })) },
      { label: "Submit to Linden-5 (mock hardware)", run: () => submitHardware() },
      { label: "Toggle Linden-5 online / offline", run: () => setBackendOnline(!get().backendOnline) },
      { label: "Share link", run: () => share() },
      { label: "Go to the start", run: () => goStep(0) },
      { label: "Go to the end", run: () => goStep(get().circuit.steps.length) },
      { label: "Toggle list view", run: () => set((s) => ({ listView: !s.listView })) },
      { label: "Toggle reduced motion", run: () => set((s) => ({ reduced: !s.reduced })) },
    ].filter((a) => !t || a.label.toLowerCase().includes(t));
  }, [q]);
  const run = (i: number) => { items[i]?.run(); set({ palette: false }); setQ(""); };
  return (
    <dialog ref={ref} className="dialog palette-dlg" aria-label="Command palette">
      <input autoFocus placeholder="Templates and actions…" value={q} role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={`pi-${k}`}
        onChange={(e) => { setQ(e.target.value); setK(0); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setK(Math.min(items.length - 1, k + 1)); } if (e.key === "ArrowUp") { e.preventDefault(); setK(Math.max(0, k - 1)); } if (e.key === "Enter") { e.preventDefault(); run(k); } }} />
      <ul id="palette-list" role="listbox">
        {items.map((it, i) => <li key={i} id={`pi-${i}`} role="option" aria-selected={i === k}><button onClick={() => run(i)}>{it.label}</button></li>)}
      </ul>
    </dialog>
  );
}

export function Help() {
  const open = useApp((s) => s.help);
  const close = useMemo(() => () => set({ help: false }), []);
  const ref = useDialog(open, close);
  const keys = [["Arrow keys (in the grid)", "move between cells"], ["H X Y Z S T R", "place H, X, Y, Z, S, T, RY at the focused cell"], ["C, V, W, O", "CNOT, CZ, SWAP, Toffoli: press once per qubit, controls first"], ["Delete", "remove the gate at the cell"], ["Space", "play / pause the steps"], ["[ ]", "step back / forward"], ["Enter", "run shots"], ["⌘K / Ctrl K / /", "commands and templates"], ["L", "list view"], ["M", "reduced motion"], ["P", "pause all motion"]];
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="help-title">
      <h2 id="help-title">Keyboard</h2>
      <table><tbody>{keys.map(([a, b]) => <tr key={a}><th scope="row"><kbd>{a}</kbd></th><td>{b}</td></tr>)}</tbody></table>
      <button onClick={close}>Close</button>
    </dialog>
  );
}
