import { expect, type Page } from "@playwright/test";

type S = Record<string, unknown> & { view: string | null; step: number; job: { status: string; message?: string; result?: { counts: Record<string, number>; swaps: number } } | null; results: { counts: Record<string, number>; noisyCounts?: Record<string, number>; shots: number; engine: string } | null };
export const state = (page: Page) => page.evaluate(() => {
  const h = (window as unknown as { __quantum?: { state: () => Record<string, unknown> } }).__quantum;
  if (!h) return { view: null, ready: false } as unknown as S;
  const s = h.state() as Record<string, unknown> & { states: { n: number; re: Float64Array; im: Float64Array }[] | null; circuit: { qubits: number; steps: unknown[] } };
  return { view: s.view, step: s.step, ready: !!s.states && !!s.engine, engine: s.engine, circuit: s.circuit, job: s.job, results: s.results, reduced: s.reduced, listView: s.listView, webgl: s.webgl, collapse: s.collapse, templateId: s.templateId, backendOnline: s.backendOnline, error: s.error,
    final: s.states ? Array.from(s.states[s.states.length - 1].re).map((re, i) => re * re + s.states![s.states!.length - 1].im[i] ** 2) : null } as unknown as S;
});
/** Bloch vectors and pairwise entanglement of what the scene is drawing right now */
export const drawn = (page: Page) => page.evaluate(() => (window as unknown as { __quantumView: { bloch: number[][]; neg: { a: number; b: number; v: number }[]; pos: number } }).__quantumView);
export async function ready(page: Page, url = "/") {
  await page.goto(url);
  await expect.poll(async () => (await state(page)).ready, { timeout: 30_000 }).toBe(true);
}
