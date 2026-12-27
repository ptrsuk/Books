import { expect } from "@playwright/test";
import { openTitle, showBars, signIn, test } from "./helpers";

test("a comic is read from right to left, a picture at a time", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "Last Stop", "Read");
  const shown = page.locator('.pdf-row:not([data-away="true"]) .pdf-page');
  await expect(shown.first().locator("canvas")).toBeVisible({ timeout: 30_000 });
  await expect(shown.first()).toHaveAttribute("data-page", "1");
  // The left arrow goes on, and so does a click on the left side.
  await page.keyboard.press("ArrowLeft");
  await expect(shown.first()).toHaveAttribute("data-page", "2");
  const box = (await page.locator(".pdf-scroll").boundingBox())!;
  const click = (across: number) => page.mouse.click(box.x + box.width * across, box.y + box.height / 2);
  if ((await shown.count()) === 2) {
    // Side by side, the third page lies to the left of the second.
    const [second, third] = [(await shown.nth(0).boundingBox())!, (await shown.nth(1).boundingBox())!];
    expect(third.x).toBeLessThan(second.x);
  } else {
    await click(0.1);
    await expect(shown.first()).toHaveAttribute("data-page", "3");
    await page.keyboard.press("ArrowRight");
  }
  await expect(shown.first()).toHaveAttribute("data-page", "2");
  await click(0.9);
  await expect(shown.first()).toHaveAttribute("data-page", "1");
  await page.keyboard.press("ArrowLeft");
  await expect(shown.first()).toHaveAttribute("data-page", "2");
  // It is the second picture: green.
  await expect
    .poll(() =>
      shown.first().locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
        const [red, green] = canvas.getContext("2d")!.getImageData(canvas.width / 2, canvas.height * 0.8, 1, 1).data;
        return green! > red! + 60;
      }),
    )
    .toBe(true);
  await showBars(page);
  await expect(page.locator(".reader-progress")).toContainText("Page 2 of 3");
});
