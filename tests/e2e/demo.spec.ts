// Blueprint 09, section 17, end to end.
import { expect, test } from "@playwright/test";
import { drawn, ready, state } from "./helpers.ts";

test("one qubit -> two qubits, H then CNOT -> Bloch + entanglement -> 1,000 shots -> noise -> Grover -> mock hardware", async ({ page }) => {
  await ready(page);
  // the scroll intro: one qubit, then two, measurement, many qubits
  const intro = page.getByLabel("Introduction");
  await expect(page.getByRole("heading", { name: /A qubit is a point on a sphere/ })).toBeVisible();
  for (const n of [1, 2, 3]) {
    await intro.evaluate((el, k) => el.querySelectorAll("[data-chapter]")[k].scrollIntoView(), n);
    await expect.poll(async () => (await state(page)).view).toBe(`intro${n}`);
  }
  await page.getByRole("button", { name: "Open the lab" }).click();
  await expect.poll(async () => (await state(page)).view).toBe("lab");

  // 1-2. two qubits, an empty circuit, then H (drag and drop) and CNOT (keyboard: C on the control, C on the target)
  await page.evaluate(() => (window as unknown as { __quantumTest: { blank(n: number): void } }).__quantumTest.blank(2));
  await expect.poll(async () => ((await state(page)).circuit as { steps: unknown[] }).steps.length).toBe(0);
  await page.getByRole("button", { name: /^Hadamard/ }).dragTo(page.getByRole("gridcell", { name: "q0, step 1, empty" }));
  await expect(page.getByRole("gridcell", { name: /q0, step 1: H/ })).toBeVisible();
  await page.getByRole("gridcell", { name: "q0, step 2, empty" }).focus();
  await page.keyboard.press("c");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("c");
  await expect(page.getByRole("gridcell", { name: /q1, step 2: CNOT target/ })).toBeVisible();

  // 3. the Bloch spheres and the entanglement field follow the state, step by step
  await page.getByRole("button", { name: "Back to the start" }).click();
  await page.getByRole("button", { name: "Step forward" }).click();
  await expect.poll(async () => (await drawn(page)).pos).toBe(1);
  let d = await drawn(page);
  expect(d.bloch[0][0]).toBeCloseTo(1, 2); // |+>: on the equator, x = 1
  await expect.poll(async () => (await drawn(page)).neg[0]?.v).toBeCloseTo(0, 3); // the field is recomputed a frame or two after the arrow lands
  await page.getByRole("button", { name: "Step forward" }).click();
  await expect.poll(async () => (await drawn(page)).pos).toBe(2);
  d = await drawn(page);
  expect(Math.hypot(...d.bloch[0])).toBeLessThan(0.01); // maximally entangled: the arrow sits at the centre
  await expect.poll(async () => (await drawn(page)).neg[0]?.v).toBeCloseTo(0.5, 3);
  await expect(page.getByText(/Entangled pairs: q0–q1 0.50/)).toBeVisible();

  // 4. 1,000 shots: only 00 and 11
  await page.getByRole("button", { name: /Run 1,000 shots/ }).click();
  await expect.poll(async () => (await state(page)).results?.shots).toBe(1000);
  const counts = (await state(page)).results!.counts;
  expect(Object.keys(counts).sort()).toEqual(["00", "11"]);
  expect(counts["00"] + counts["11"]).toBe(1000);

  // 5. noise: 01 and 10 appear, and the distance from ideal is reported
  await page.getByLabel(/Noise \(exact density matrix/).check();
  await page.getByRole("button", { name: /Run 1,000 shots/ }).click();
  await expect(page.getByText(/noise moved the distribution by/)).toBeVisible();
  const noisy = (await state(page)).results!.noisyCounts!;
  expect((noisy["01"] ?? 0) + (noisy["10"] ?? 0)).toBeGreaterThan(0);

  // deep link restores circuit, step and noise
  await expect.poll(() => page.url()).toContain("c=2_h0_cx0.1");
  await expect.poll(() => page.url()).toContain("noise=");
  const link = page.url().replace("http://127.0.0.1:8519", "");

  // 6. Grover template: the marked item dominates
  await page.getByLabel("Load a template").selectOption("grover3");
  await page.getByLabel(/Noise \(exact density matrix/).uncheck();
  await page.getByRole("button", { name: /Run 1,000 shots/ }).click();
  await expect.poll(async () => (await state(page)).results?.counts["101"] ?? 0).toBeGreaterThan(900);

  // 7. submit to the mock hardware backend: queued, then completed with routing stats
  await page.getByRole("button", { name: "Submit to Linden-5" }).click();
  await expect(page.getByText(/: queued/)).toBeVisible();
  await expect.poll(async () => (await state(page)).job?.status, { timeout: 30_000 }).toBe("completed");
  const job = (await state(page)).job!;
  expect(job.result!.swaps).toBe(10);
  expect(job.result!.counts["101"]).toBeLessThan(600); // routing and noise cost Grover most of its advantage on this device
  await expect(page.locator(".job").getByText(/10 SWAPs inserted/)).toBeVisible();

  await ready(page, link);
  await expect.poll(async () => (await state(page)).view).toBe("lab");
  expect((await state(page)).step).toBe(2);
  await expect(page.getByLabel(/Noise \(exact density matrix/)).toBeChecked();
});
