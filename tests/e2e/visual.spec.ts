// Visual regression on key motion states (settled with reduced motion): one qubit at the equator, the Bell pair's field, the
// intro's collapsed measurement.
import { expect, test } from "@playwright/test";
import { ready } from "./helpers.ts";

test.use({ reducedMotion: "reduce" });
test("Bloch states and entanglement field", async ({ page }) => {
  await ready(page, "/?tpl=bell&s=1&rm=1");
  await page.waitForTimeout(500);
  await expect(page.locator(".scene-wrap")).toHaveScreenshot("bell-step1.png");
  await page.getByRole("button", { name: "Step forward" }).click();
  await page.waitForTimeout(500);
  await expect(page.locator(".scene-wrap")).toHaveScreenshot("bell-step2-field.png");
  await ready(page, "/");
  await page.getByLabel("Introduction").evaluate((el) => el.querySelectorAll("[data-chapter]")[2].scrollIntoView({ block: "end" }));
  await page.waitForTimeout(800);
  await expect(page).toHaveScreenshot("intro-collapse.png", { mask: [page.locator(".chapter")] });
});
