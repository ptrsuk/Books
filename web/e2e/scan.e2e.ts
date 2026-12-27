import { expect } from "@playwright/test";
import { openTitle, showBars, signIn, test } from "./helpers";

// WebKit hides the requests of a page a service worker controls from the test's routes.
test.use({ serviceWorkers: "block" });

test("a scanned book is searched, and its words selected, by what was read off its pages", async ({ page }) => {
  await page.route(/\/api\/editions\/[^/]+\/scan$/, (route) =>
    route.fulfill({ json: { pages: [{ page: 2, lines: [["The lighthouse keeper climbed", 0.15, 0.2, 0.6, 0.03], ["the stairs every evening.", 0.15, 0.24, 0.5, 0.03]] }] } }),
  );
  await signIn(page);
  await openTitle(page, "The Scan", "Read");
  await expect(page.locator(".pdf-page canvas:visible").first()).toBeVisible({ timeout: 30_000 });
  await showBars(page);
  await page.getByRole("button", { name: "Search in this book" }).click();
  await page.getByRole("searchbox").fill("keeper climbed the stairs");
  const hits = page.locator(".search-panel .mark");
  await expect(hits).toHaveCount(1);
  await hits.first().click();
  const sheet = page.locator('.pdf-page[data-page="2"]');
  await expect(sheet.locator(".pdf-found").first()).toBeInViewport();

  // The unseen words lie over the printed ones, as wide as they are.
  const line = sheet.locator(".scanned span").first();
  const [box, whole] = [(await line.boundingBox())!, (await sheet.boundingBox())!];
  expect((box.x - whole.x) / whole.width).toBeCloseTo(0.15, 1);
  expect(box.width / whole.width).toBeCloseTo(0.6, 1);
  expect((box.y - whole.y) / whole.height).toBeCloseTo(0.2, 1);
  await line.selectText();
  expect(await page.evaluate(() => getSelection()!.toString())).toContain("lighthouse keeper");
});
