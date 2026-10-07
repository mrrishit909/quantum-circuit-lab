// Performance benchmark by qubit count, in the browser's own worker: TypeScript vs Rust/WASM kernels, plus frame telemetry.
import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { ready, state } from "./helpers.ts";

test("kernel benchmark 12-20 qubits in the worker, WASM faster from 16 up", async ({ page }) => {
  await ready(page, "/?tpl=qft3&enter=1");
  expect(((await state(page)).engine as { wasm: boolean }).wasm).toBe(true);
  await page.getByRole("button", { name: "Telemetry" }).click();
  await page.getByRole("button", { name: /Benchmark the kernels/ }).click();
  await expect(page.locator("table.bench")).toBeVisible({ timeout: 90_000 });
  const rows = await page.locator("table.bench tbody tr").evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent ?? "")));
  expect(rows).toHaveLength(5);
  const msOf = (t: string) => (t.endsWith(" s") ? parseFloat(t) * 1000 : parseFloat(t));
  for (const [q, ts, wasm] of rows) if (+q >= 16) expect(msOf(wasm)).toBeLessThan(msOf(ts));
  const t = await page.evaluate(() => (window as unknown as { __quantum: { telemetry: () => Record<string, unknown> } }).__quantum.telemetry());
  expect(t.fps as number).toBeGreaterThan(0);
  mkdirSync("docs", { recursive: true });
  writeFileSync("docs/performance-e2e.json", JSON.stringify({ note: "headless Chrome with SwiftShader (software GL): FPS is a floor; kernel timings are CPU and not affected", rows, telemetry: t }, null, 1));
});
