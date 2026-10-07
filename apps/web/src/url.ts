// Deep links: circuit, step, noise, shots and view live in the query string.
import { decode, encode, type Circuit, type Noise } from "@quantum/domain";

export interface LinkState { c?: Circuit; s?: number; noise?: Noise; shots?: number; tpl?: string; view?: "list"; rm?: boolean; enter?: boolean; run?: boolean }

export function readLink(search: string): LinkState {
  const q = new URLSearchParams(search), out: LinkState = {};
  const c = q.get("c");
  if (c) { try { out.c = decode(c); } catch { /* ignore a bad circuit, keep the default */ } }
  const s = Number(q.get("s"));
  if (q.has("s") && Number.isInteger(s) && s >= 0) out.s = s;
  const nz = q.get("noise");
  if (nz) { const [d1, d2, dmp, ro] = nz.split(",").map(Number); if ([d1, d2, dmp, ro].every((v) => Number.isFinite(v) && v >= 0 && v <= 0.75)) out.noise = { depol1: d1, depol2: d2, damping: dmp, readout: Math.min(ro, 0.5) }; }
  const shots = Number(q.get("shots"));
  if (Number.isInteger(shots) && shots >= 1 && shots <= 100000) out.shots = shots;
  const tpl = q.get("tpl");
  if (tpl && /^[a-z0-9-]{2,20}$/.test(tpl)) out.tpl = tpl;
  if (q.get("view") === "list") out.view = "list";
  if (q.get("rm") === "1") out.rm = true;
  if (q.get("enter") === "1") out.enter = true;
  if (q.get("run") === "1") out.run = true;
  return out;
}

export function writeLink(s: LinkState): string {
  const q = new URLSearchParams();
  if (s.c) q.set("c", encode(s.c));
  if (s.s !== undefined) q.set("s", String(s.s));
  if (s.noise) q.set("noise", [s.noise.depol1, s.noise.depol2, s.noise.damping, s.noise.readout].map((v) => +v.toFixed(4)).join(","));
  if (s.shots) q.set("shots", String(s.shots));
  if (s.view) q.set("view", s.view);
  if (s.rm) q.set("rm", "1");
  const str = q.toString();
  return str ? `?${str}` : "";
}
