import { expect } from "@playwright/test";
import { openTitle, showBars, signIn, test } from "./helpers";

// A browser a year or two old lacks the newest language features. Nothing in
// the reader may need them: here they are taken away from the page before it
// loads. (PDF.js's worker runs outside the page and keeps the real ones.)

test("a PDF opens in a browser without the newest language features", async ({ page }) => {
  await page.addInitScript(() => {
    const strip = (owner: object, names: string[]) => {
      for (const name of names) delete (owner as Record<string, unknown>)[name];
    };
    strip(Promise, ["try", "withResolvers"]);
    strip(Map.prototype, ["getOrInsert", "getOrInsertComputed"]);
    strip(WeakMap.prototype, ["getOrInsert", "getOrInsertComputed"]);
    strip(Math, ["sumPrecise"]);
    strip(URL, ["parse"]);
    strip(Uint8Array, ["fromBase64", "fromHex"]);
    strip(Uint8Array.prototype, ["toBase64", "toHex"]);
  });
  await signIn(page);
  expect(await page.evaluate(() => "try" in Promise || "getOrInsert" in Map.prototype)).toBe(false);
  await openTitle(page, "Field Notes", "Read");
  await expect(page.locator(".pdf-page canvas:visible").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".page-jump")).toContainText("of 14");
  // Another test may have left the book further on.
  await showBars(page);
  await page.getByLabel("Go to page").fill("1");
  await page.getByLabel("Go to page").press("Enter");
  await expect(page.locator('.pdf-page[data-page="1"] .textLayer')).toContainText("Section 1");
});
