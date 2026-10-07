export const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
export const n = (x: number) => x.toLocaleString("en-US");
export const ms = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${x.toFixed(x < 10 ? 2 : 0)} ms`);
/** phase angle of an amplitude in multiples of pi, e.g. "0.25π" */
export const phase = (re: number, im: number) => { const a = Math.atan2(im, re) / Math.PI; return Math.abs(a) < 5e-4 ? "0" : `${+a.toFixed(3)}π`; };
/** HSL colour for a phase, so the amplitude bars carry phase as hue (and as text in the table) */
export const phaseColour = (re: number, im: number) => `hsl(${((Math.atan2(im, re) / Math.PI) * 180 + 190 + 360) % 360} 70% 62%)`; // phase 0 = cyan
export const ket = (b: string) => `|${b}⟩`;
