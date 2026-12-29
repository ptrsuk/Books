import { expect, type Page } from "@playwright/test";
import { bookReady, openTitle, signIn, test } from "./helpers";

// A tap anywhere on a page brings the bars up or puts them away, and never turns it.

async function tapAllOver(page: Page, place: () => Promise<unknown>) {
  const bar = page.locator(".reader-bar.top");
  const { width, height } = page.viewportSize()!;
  const before = await place();
  for (const across of [0.06, 0.94, 0.5]) {
    const shown = (await bar.getAttribute("data-visible")) === "true";
    await page.mouse.click(width * across, height * 0.45);
    await expect(bar).toHaveAttribute("data-visible", String(!shown));
    await page.waitForTimeout(500);
    expect(await place()).toEqual(before);
  }
}

test("a tap at the side of a book's page is for the bars", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(800);
  const place = () =>
    page
      .locator("iframe.readium-navigator-iframe:visible")
      .first()
      .evaluate((each) => [(each as HTMLIFrameElement).src, (each as HTMLIFrameElement).contentDocument!.scrollingElement!.scrollLeft]);
  await tapAllOver(page, place);
});

test("a tap at the side of a page of pictures is for the bars", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "River Plates", "Read");
  await bookReady(page);
  // Its name comes a moment after the picture.
  await expect(page.locator(".page-line").first()).toContainText("Plate");
  await tapAllOver(page, () => page.locator(".page-line").first().textContent());
});

test("a tap at the side of a PDF's page is for the bars", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "Field Notes", "Read");
  await expect(page.locator(".pdf-page canvas:visible").first()).toBeVisible({ timeout: 30_000 });
  await tapAllOver(page, () => page.locator('.pdf-row:not([data-away="true"]) .pdf-page').first().getAttribute("data-page"));
});
