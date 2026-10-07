// Reduced motion keeps every fact and task; the circuit editor works by keyboard alone and every cell has a name.
import { expect, test } from "@playwright/test";
import { drawn, ready, state } from "./helpers.ts";

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  test("states land instantly; measurement still collapses; nothing is lost", async ({ page }) => {
    await ready(page, "/?tpl=bell&s=0");
    expect((await state(page)).reduced).toBe(true);
    await page.getByRole("button", { name: "Go to the end" }).click();
    // no tween: the first value that differs from 0 is already the end (never a fraction in between)
    const seen: number[] = [];
    await expect.poll(async () => { const p = (await drawn(page)).pos; seen.push(p); return p; }, { intervals: [10], timeout: 2000 }).toBe(2);
    expect(seen.filter((p) => p > 0 && p < 2)).toEqual([]);
    await page.getByRole("button", { name: "Measure once" }).click();
    await expect(page.getByText(/Measured \|(00|11)⟩/)).toBeVisible();
    expect((await state(page)).collapse).toMatchObject({ phase: "collapsed" });
  });
});

test("keyboard only: build a GHZ circuit, step it, read it as a table", async ({ page }) => {
  await ready(page, "/?enter=1");
  await page.evaluate(() => (window as unknown as { __quantumTest: { blank(n: number): void } }).__quantumTest.blank(3));
  const first = page.getByRole("gridcell", { name: "q0, step 1, empty" });
  await first.focus();
  await page.keyboard.press("h");                       // H on q0, focus moves on
  await page.getByRole("gridcell", { name: "q0, step 2, empty" }).focus();
  await page.keyboard.press("c"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("c");
  await page.getByRole("gridcell", { name: "q1, step 3, empty" }).focus();
  await page.keyboard.press("c"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("c");
  await expect.poll(async () => JSON.stringify((await state(page)).circuit)).toContain('"CNOT","qubits":[1,2]');
  // Delete removes, typing replaces
  await page.getByRole("gridcell", { name: /q0, step 1: H/ }).focus();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("gridcell", { name: "q0, step 1, empty" })).toBeVisible();
  await page.keyboard.press("h");
  // every cell and button is named
  const unnamed = await page.locator("button:visible").evaluateAll((bs) => bs.filter((b) => !(b.textContent ?? "").trim() && !b.getAttribute("aria-label")).length);
  expect(unnamed).toBe(0);
  await page.locator("body").click({ position: { x: 5, y: 700 } });
  await page.keyboard.press("l");
  const list = page.getByRole("main", { name: "List view" });
  await expect(list.getByRole("table").first()).toBeVisible();
  await expect(list.getByText("CNOT on q1 → q2")).toBeVisible();
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard" })).toBeVisible();
});
