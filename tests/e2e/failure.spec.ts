// The backend goes offline with a job queued: the job is held (not lost, not failed) and completes when the backend returns.
import { expect, test } from "@playwright/test";
import { ready, state } from "./helpers.ts";
// Chrome on the Linux CI runner sometimes crashes the tab ("This page couldn't load") right after a WebGL context is
// lost on purpose; the app's own handler only flips a flag. On CI these tests get two retries and must still pass.
test.describe.configure({ retries: process.env.CI ? 2 : 0 });

test("mock backend outage holds the queued job, recovery completes it", async ({ page }) => {
  await ready(page, "/?tpl=bell&enter=1");
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: "Take Linden-5 offline" }).click();
  await expect(page.getByText("▲ offline")).toBeVisible();
  await page.getByRole("button", { name: "Submit to Linden-5" }).click();
  await expect.poll(async () => (await state(page)).job?.message ?? "", { timeout: 15_000 }).toMatch(/backend offline/);
  await page.waitForTimeout(3000);
  expect((await state(page)).job?.status).toBe("queued");
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: "Bring Linden-5 back online" }).click();
  await expect.poll(async () => (await state(page)).job?.status, { timeout: 30_000 }).toBe("completed");
});

test("GPU context loss falls back to tables and comes back", async ({ page }) => {
  await ready(page, "/?tpl=bell&enter=1");
  const ok = await page.evaluate(() => !!document.querySelector<HTMLCanvasElement>(".bloch canvas")?.getContext("webgl2")?.getExtension("WEBGL_lose_context"));
  test.skip(!ok, "no WEBGL_lose_context");
  await page.evaluate(() => { const x = document.querySelector<HTMLCanvasElement>(".bloch canvas")!.getContext("webgl2")!.getExtension("WEBGL_lose_context")!; (window as unknown as { __lose: unknown }).__lose = x; x.loseContext(); });
  await expect.poll(async () => (await state(page)).webgl).toBe("lost");
  await expect(page.getByRole("main", { name: "List view" })).toContainText("GPU context was lost");
  await page.evaluate(() => (window as unknown as { __lose: { restoreContext(): void } }).__lose.restoreContext());
  await expect.poll(async () => (await state(page)).webgl).toBe("ok");
});
