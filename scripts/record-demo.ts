// Records the section 17 scenario as a captioned video (docs/video/demo.webm; convert with ffmpeg). Drives the static export served by
// scripts/serve.ts on :8519. Captions are an overlay injected for the recording only.
import { chromium, type Page } from "@playwright/test";
import { mkdirSync, renameSync } from "node:fs";

const url = process.env.URL ?? "http://127.0.0.1:8519/";
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
mkdirSync("docs/video", { recursive: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: "docs/video", size: { width: 1280, height: 720 } } });
const page = await ctx.newPage();
const wait = (ms: number) => page.waitForTimeout(ms);
async function caption(p: Page, text: string, ms = 3500) {
  await p.evaluate((t) => {
    let el = document.getElementById("rec-caption");
    if (!el) { el = document.createElement("div"); el.id = "rec-caption"; el.style.cssText = "position:fixed;left:50%;top:64px;transform:translateX(-50%);z-index:99;max-width:860px;padding:10px 16px;border-radius:10px;background:rgba(6,9,18,.9);border:1px solid #5ef2c2;color:#e6ebf2;font:15px/1.4 system-ui;text-align:center;pointer-events:none"; document.body.appendChild(el); }
    el.textContent = t;
  }, text);
  await wait(ms);
}
const st = () => page.evaluate(() => (window as unknown as { __quantum: { state: () => { job: { status: string } | null; results: unknown } } }).__quantum.state());

await page.goto(url);
await page.waitForFunction(() => !!(window as unknown as { __quantum?: { state: () => { states: unknown } } }).__quantum?.state().states, null, { timeout: 60_000 });
await caption(page, "QUANTUM: a circuit lab where the state is visible. Everything is simulated in your browser; the hardware is a mock.", 5500);
const intro = page.getByLabel("Introduction");
const scroll = async (n: number) => { for (let i = 0; i < n; i++) { await intro.evaluate((el) => el.scrollBy(0, 40)); await wait(90); } };
await caption(page, "Scrolling applies a Hadamard gradually: the arrow follows the real rotation H^t from |0⟩ to the equator.", 300);
await scroll(9); await wait(2500);
await caption(page, "Two qubits: H, then a CNOT. Both arrows shrink to the centre and the violet arc (their entanglement) grows to 0.5.", 300);
await scroll(18); await wait(3000);
await caption(page, "Measuring the Bell pair picks one answer: the state collapses to 00, both arrows to the north pole.", 300);
await scroll(18); await wait(3000);
await caption(page, "Four qubits in a GHZ state: every arrow at the centre, yet no pair entangled on its own, so no arcs.", 300);
await scroll(18); await wait(3500);
await page.getByRole("button", { name: "Open the lab" }).click();
await page.evaluate(() => (window as unknown as { __quantumTest: { blank(n: number): void } }).__quantumTest.blank(2));
await caption(page, "The lab: two qubits and an empty circuit. Gates are dragged onto the grid, or placed with the keyboard.", 3500);
await page.getByRole("button", { name: /^Hadamard/ }).dragTo(page.getByRole("gridcell", { name: "q0, step 1, empty" }));
await caption(page, "H on q0: its arrow swings to the equator; q1 stays at |0⟩.", 3500);
await page.getByRole("gridcell", { name: "q0, step 2, empty" }).focus();
await page.keyboard.press("c"); await wait(400); await page.keyboard.press("ArrowDown"); await wait(300); await page.keyboard.press("c");
await caption(page, "CNOT from q0 to q1 (keyboard: C on the control, C on the target). The entanglement arc appears.", 4000);
await page.getByRole("button", { name: "Back to the start" }).click(); await wait(1200);
await page.getByRole("button", { name: "Play", exact: true }).click();
await caption(page, "Playing step by step: positions in between are real fractional gates, so the state at every frame is a valid quantum state.", 5500);
await page.getByRole("button", { name: /Run 1,000 shots/ }).click();
await caption(page, "1,000 shots: only 00 and 11, about half each.", 4000);
await page.getByRole("button", { name: "Measure once" }).click();
await caption(page, "One measurement: the arrows jump to the poles of the outcome.", 3500);
await page.getByLabel(/Noise \(exact density matrix/).check();
await page.getByRole("button", { name: /Run 1,000 shots/ }).click();
await caption(page, "With noise (depolarizing, amplitude damping, readout error), 01 and 10 appear. The noisy distribution is computed exactly with a density matrix.", 6000);
// a rotation with an editable angle: dragging the angle turns the arrow continuously
await page.evaluate(() => (window as unknown as { __quantumTest: { blank(n: number): void } }).__quantumTest.blank(1));
await page.getByLabel(/Noise \(exact density matrix/).uncheck();
await page.getByRole("gridcell", { name: "q0, step 1, empty" }).focus();
await page.keyboard.press("r");
await page.getByRole("gridcell", { name: /q0, step 1: RY/ }).focus();
await caption(page, "RY with an editable angle. Dragging the angle turns the arrow around the y axis; the amplitude bars follow.", 1500);
const angle = page.getByLabel("Rotation angle");
for (let k = 0; k < 24; k++) { await angle.focus(); await page.keyboard.press(k < 16 ? "ArrowRight" : "ArrowLeft"); await wait(220); }
await wait(1500);
await page.getByLabel("Load a template").selectOption("teleport");
await caption(page, "Teleportation moves q0's state onto q2 using one shared Bell pair. Corrections are controlled gates here (deferred measurement).", 3000);
await page.getByRole("button", { name: "Play", exact: true }).click(); await wait(5500);
await caption(page, "At the end q2's arrow points where q0's started, while q0 and q1 are left at the equator.", 5000);
await page.getByLabel("Load a template").selectOption("qft3");
await page.getByRole("button", { name: "Go to the end" }).click();
await caption(page, "The quantum Fourier transform of |001⟩: all eight outcomes equally likely, and the colours show the phases rising by a quarter turn each.", 6500);
await page.getByLabel("Load a template").selectOption("grover3");
await page.getByLabel(/Noise \(exact density matrix/).uncheck();
await caption(page, "Grover search on three qubits for the marked item 101: two iterations.", 2500);
await page.getByRole("button", { name: "Play", exact: true }).click(); await wait(7000);
await page.getByRole("button", { name: "Go to the end" }).click();
await page.getByRole("button", { name: /Run 1,000 shots/ }).click();
await caption(page, "Ideal simulation: 101 comes out about 94.5% of the time.", 4500);
await page.getByRole("button", { name: /Failure lab/ }).click();
await page.getByRole("menuitem", { name: "Take Linden-5 offline" }).click();
await page.getByRole("button", { name: "Submit to Linden-5" }).click();
await caption(page, "Submitting to Linden-5, a mock 5-qubit backend with a linear coupling map. It is offline: the job stays queued and is retried, not lost.", 6000);
await page.getByRole("button", { name: /Failure lab/ }).click();
await page.getByRole("menuitem", { name: "Bring Linden-5 back online" }).click();
await caption(page, "Back online: the job runs. Toffolis become CNOTs and T gates, and 10 SWAPs are needed to bring qubits next to each other.", 3000);
for (let i = 0; i < 40; i++) { if ((await st()).job?.status === "completed") break; await wait(500); }
await page.locator(".right").evaluate((el) => el.scrollIntoView({ block: "end" }));
await caption(page, "On the noisy device the marked item drops to about 40%: routing and two-qubit errors cost Grover most of its advantage.", 6500);
await page.evaluate(() => window.scrollTo(0, 0));
await page.getByRole("button", { name: "Telemetry" }).click();
await page.getByRole("button", { name: /Benchmark the kernels/ }).click();
await caption(page, "The state vector runs in Rust compiled to WebAssembly, in a Web Worker: about twice as fast as the TypeScript kernel at 16 to 20 qubits.", 7000);
await page.getByRole("button", { name: "Telemetry" }).click();
await page.locator("body").click({ position: { x: 5, y: 700 } });
await page.keyboard.press("l");
await caption(page, "List view: every amplitude with its phase, each qubit's Bloch vector and every pair's entanglement, as tables.", 6500);
await page.keyboard.press("l");
await caption(page, "Simulated throughout. Code, tests and write-up: github.com/mrrishit909/quantum-circuit-lab.", 4000);
const v = page.video();
await ctx.close();
await browser.close();
if (v) renameSync(await v.path(), "docs/video/demo.webm");
console.log("wrote docs/video/demo.webm");
