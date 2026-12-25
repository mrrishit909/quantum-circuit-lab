"use client";
// One Bloch sphere per qubit. Each arrow is that qubit's reduced state: on the surface when the qubit is pure, shorter when it is
// entangled with the others (or noisy), at the centre when maximally entangled. Arcs between spheres are pairwise entanglement
// (negativity of the pair's reduced state): thickness and particle flow scale with it, and it is 0 for pairs that are not entangled
// with each other even when each is entangled with the rest (GHZ). Everything drawn is computed from the state at the current,
// possibly fractional, circuit position.
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { bloch, decode, negativity, run, stateAt, type State } from "@quantum/domain";
import { INTRO_CIRCUITS, isIntro } from "../journey.ts";
import { collapseFraction, drawState, frame, introScroll, telemetry } from "../runtime.ts";
import { get, set } from "../store.ts";

const MAXQ = 8, SP = 2.7;
const intro = INTRO_CIRCUITS.map((s) => { const c = decode(s); return { c, states: run(c) }; });

/** what to draw this frame: the intro's own circuit at the scroll fraction, or the lab circuit at the tweened position */
export const view = { n: 1, state: null as State | null, pos: 0, neg: [] as { a: number; b: number; v: number }[], bloch: [] as [number, number, number][] };
if (typeof window !== "undefined") (window as unknown as { __quantumView: typeof view }).__quantumView = view; // read-only, for tests

function sphereGeometry() {
  const pts: THREE.Vector3[] = [];
  const ring = (f: (t: number) => THREE.Vector3) => { for (let i = 0; i < 64; i++) { pts.push(f((i / 64) * Math.PI * 2), f(((i + 1) / 64) * Math.PI * 2)); } };
  ring((t) => new THREE.Vector3(Math.cos(t), 0, Math.sin(t)));
  ring((t) => new THREE.Vector3(Math.cos(t), Math.sin(t), 0));
  ring((t) => new THREE.Vector3(0, Math.sin(t), Math.cos(t)));
  for (const [a, b] of [[[-1.15, 0, 0], [1.15, 0, 0]], [[0, -1.15, 0], [0, 1.15, 0]], [[0, 0, -1.15], [0, 0, 1.15]]] as const) pts.push(new THREE.Vector3(...a), new THREE.Vector3(...b));
  return new THREE.BufferGeometry().setFromPoints(pts);
}

// the usual Bloch drawing: z (|0>) up, x toward the viewer, y to the right; scene (x right, y up, z toward the camera)
const toScene = (r: [number, number, number]) => new THREE.Vector3(r[1], r[2], r[0]);
let negAt = -1, negN = -1, lastNeg = 0;

function Spheres() {
  const geo = useMemo(sphereGeometry, []);
  const group = useRef<THREE.Group>(null);
  const arrows = useMemo(() => Array.from({ length: MAXQ }, () => {
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]), new THREE.LineBasicMaterial({ color: "#7ee0ff" }));
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.075, 16, 12), new THREE.MeshBasicMaterial({ color: "#7ee0ff" }));
    const trailPos = new Float32Array(48 * 3);
    const trail = new THREE.Line(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(trailPos, 3)), new THREE.LineBasicMaterial({ color: "#7ee0ff", transparent: true, opacity: 0.35 }));
    return { line, tip, trail, trailPos, hist: [] as THREE.Vector3[] };
  }), []);
  const arcs = useMemo(() => Array.from({ length: (MAXQ * (MAXQ - 1)) / 2 }, () => {
    const pos = new Float32Array(41 * 3);
    const line = new THREE.Line(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(pos, 3)), new THREE.LineBasicMaterial({ color: "#c792ff", transparent: true, opacity: 0 }));
    const pp = new Float32Array(24 * 3);
    const parts = new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(pp, 3)), new THREE.PointsMaterial({ color: "#e7d2ff", size: 0.09, transparent: true, opacity: 0 }));
    return { line, pos, parts, pp, phase: Math.random() };
  }), []);
  const { camera, size } = useThree();

  useFrame((_, dt) => {
    const s = get();
    telemetry.frame(performance.now());
    const pos = frame(dt * 1000);
    let st: State | null, n: number, introCollapse = 0;
    if (isIntro(s.view)) {
      // a chapter is current from half a chapter before it to half after; its gates complete as it arrives (f = k)
      const ch = Math.min(3, Math.round(introScroll.f)), local = ch === 0 ? introScroll.f : introScroll.f - (ch - 0.5);
      const f = s.reduced ? (local > 0.25 ? 1 : 0) : Math.min(1, Math.max(0, local * 2));
      const ic = intro[ch];
      // chapter 2 shows the finished Bell pair and collapses it to 00 as you scroll on
      st = ch === 2 ? ic.states[ic.states.length - 1] : stateAt(ic.c, ic.states, f * ic.c.steps.length);
      if (ch === 2) introCollapse = f;
      n = ic.c.qubits;
      view.pos = ch === 2 ? ic.c.steps.length + introCollapse : f * ic.c.steps.length;
    } else {
      st = s.states && s.states.length === s.circuit.steps.length + 1 && s.states[0].n === s.circuit.qubits ? drawState(pos) : view.state;
      n = st?.n ?? s.circuit.qubits;
      view.pos = pos;
    }
    if (!st) return;
    view.state = st; view.n = n;
    // after a measurement, arrows go to the measured poles (the collapse animates over COLLAPSE_MS)
    const out = introCollapse > 0 ? "00" : s.collapse.outcome && !isIntro(s.view) && s.collapse.phase !== "idle" ? s.collapse.outcome : null;
    const cf = introCollapse > 0 ? introCollapse : out ? (s.collapse.phase === "collapsed" ? 1 : collapseFraction()) : 0;
    view.bloch = Array.from({ length: n }, (_, q) => {
      const b = bloch(st!, q);
      if (!out) return b;
      const z = out[n - 1 - q] === "1" ? -1 : 1;
      return [b[0] * (1 - cf), b[1] * (1 - cf), b[2] * (1 - cf) + z * cf] as [number, number, number];
    });
    // pairwise negativity: recomputed when the position moves (it costs 2^n x 16 per pair), and once more when it lands on a step,
    // so the field at rest is the step's own state and not a value from the last few thousandths of the tween
    const now = performance.now();
    const landed = Number.isInteger(view.pos) && view.pos !== negAt;
    if ((Math.abs(view.pos - negAt) > 0.004 || landed || n !== negN || out) && now - lastNeg > 30) {
      view.neg = [];
      if (!out) for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) view.neg.push({ a, b, v: n <= MAXQ ? negativity(st, a, b) : 0 });
      negAt = view.pos; negN = n; lastNeg = now;
    }
    const x0 = (-(n - 1) * SP) / 2;
    for (let q = 0; q < MAXQ; q++) {
      const A = arrows[q], vis = q < n;
      A.line.visible = A.tip.visible = A.trail.visible = vis;
      if (!vis) continue;
      const v = toScene(view.bloch[q]);
      const o = new THREE.Vector3(x0 + q * SP, 0, 0);
      const p = A.line.geometry.getAttribute("position") as THREE.BufferAttribute;
      p.setXYZ(0, o.x, o.y, o.z); p.setXYZ(1, o.x + v.x, o.y + v.y, o.z + v.z); p.needsUpdate = true;
      A.tip.position.set(o.x + v.x, o.y + v.y, o.z + v.z);
      if (!s.reduced && !s.motionPaused) { A.hist.push(A.tip.position.clone()); if (A.hist.length > 48) A.hist.shift(); }
      if (s.reduced) A.hist = [A.tip.position.clone()];
      for (let i = 0; i < 48; i++) { const h = A.hist[Math.max(0, A.hist.length - 48 + i)] ?? A.tip.position; A.trailPos.set([h.x, h.y, h.z], i * 3); }
      (A.trail.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    }
    let k = 0;
    for (const e of view.neg) {
      const R = arcs[k++];
      if (!R) break;
      const a = new THREE.Vector3(x0 + e.a * SP, -1.3, 0), b = new THREE.Vector3(x0 + e.b * SP, -1.3, 0);
      const mid = a.clone().add(b).multiplyScalar(0.5).add(new THREE.Vector3(0, -0.6 - 0.35 * (e.b - e.a), 0.4));
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      for (let i = 0; i <= 40; i++) { const pt = curve.getPoint(i / 40); R.pos.set([pt.x, pt.y, pt.z], i * 3); }
      (R.line.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      const w = Math.min(1, e.v / 0.5);
      (R.line.material as THREE.LineBasicMaterial).opacity = w > 0.01 ? 0.25 + 0.75 * w : 0;
      (R.parts.material as THREE.PointsMaterial).opacity = w > 0.01 && !s.reduced ? w : 0;
      if (!s.reduced && !s.motionPaused) R.phase = (R.phase + dt * (0.15 + 0.6 * w)) % 1;
      for (let i = 0; i < 24; i++) { const pt = curve.getPoint(((i / 24) + R.phase) % 1); R.pp.set([pt.x, pt.y, pt.z], i * 3); }
      (R.parts.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    }
    for (; k < arcs.length; k++) { (arcs[k].line.material as THREE.LineBasicMaterial).opacity = 0; (arcs[k].parts.material as THREE.PointsMaterial).opacity = 0; }
    // frame all spheres: the camera backs off as qubits are added
    const want = Math.max(6, (n * SP) / (size.width / size.height) / 0.75 + 2);
    camera.position.lerp(new THREE.Vector3(0.5, 2.0, want), s.reduced ? 1 : 0.08);
    camera.lookAt(0, -0.3, 0);
  });

  return (
    <group ref={group}>
      {Array.from({ length: MAXQ }, (_, q) => <SphereFrame key={q} q={q} geo={geo} />)}
      {arrows.map((a, i) => <group key={i}><primitive object={a.line} /><primitive object={a.tip} /><primitive object={a.trail} /></group>)}
      {arcs.map((r, i) => <group key={i}><primitive object={r.line} /><primitive object={r.parts} /></group>)}
    </group>
  );
}

function SphereFrame({ q, geo }: { q: number; geo: THREE.BufferGeometry }) {
  const g = useRef<THREE.Group>(null);
  useFrame(() => {
    if (!g.current) return;
    g.current.visible = q < view.n;
    g.current.position.set((-(view.n - 1) * SP) / 2 + q * SP, 0, 0);
  });
  return (
    <group ref={g}>
      <mesh><sphereGeometry args={[1, 40, 24]} /><meshBasicMaterial color="#1b2a44" transparent opacity={0.28} depthWrite={false} /></mesh>
      <lineSegments geometry={geo}><lineBasicMaterial color="#3b5277" /></lineSegments>
    </group>
  );
}

function Telemetry() {
  const { gl } = useThree();
  useEffect(() => {
    requestAnimationFrame(() => telemetry.mark("sceneLoadMs", performance.now()));
    const el = gl.domElement;
    const lost = (e: Event) => { e.preventDefault(); telemetry.contextLost(); set({ webgl: "lost" }); };
    const restored = () => set({ webgl: "ok" });
    el.addEventListener("webglcontextlost", lost); el.addEventListener("webglcontextrestored", restored);
    const iv = setInterval(() => { const i = gl.info; telemetry.sample({ calls: i.render.calls, triangles: i.render.triangles, points: i.render.points, geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs?.length ?? 0 }, view.n); }, 500);
    return () => { clearInterval(iv); el.removeEventListener("webglcontextlost", lost); el.removeEventListener("webglcontextrestored", restored); };
  }, [gl]);
  return null;
}

export default function Scene() {
  return (
    <Canvas className="bloch" aria-hidden dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true }} camera={{ fov: 40, near: 0.1, far: 200, position: [2.2, 2, 8] }}
      onCreated={({ gl, scene, camera }) => { gl.setClearColor("#060912"); const t0 = performance.now(); gl.compile(scene, camera); telemetry.mark("shaderCompileMs", performance.now() - t0); }}>
      <Telemetry />
      <Spheres />
    </Canvas>
  );
}
