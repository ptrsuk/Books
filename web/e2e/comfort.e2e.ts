import { expect, type Page } from "@playwright/test";
import { bookReady, goToChapter, openTitle, showBars, signIn, test } from "./helpers";

// Easier on the eyes and the thumb: trimmed PDF pages, warm pages, footnotes in place.

test.beforeEach(async ({ page }) => signIn(page));

async function settings(page: Page) {
  await showBars(page);
  await page.getByRole("button", { name: "Display settings" }).click();
}

test("a PDF is shown without its empty edges, and whole when asked", async ({ page }) => {
  await openTitle(page, "Field Notes", "Read");
  const row = page.locator('.pdf-row:not([data-away="true"])');
  await expect(row.locator('.pdf-trim[data-trimmed="true"]').first()).toBeVisible({ timeout: 30_000 });
  const measure = () =>
    row
      .locator(".pdf-trim")
      .first()
      .evaluate((box) => {
        const [seen, all] = [box.getBoundingClientRect(), box.querySelector(".pdf-page")!.getBoundingClientRect()];
        const words = [...box.querySelectorAll(".textLayer span")].map((word) => word.getBoundingClientRect()).filter((word) => word.width > 0);
        return {
          part: (seen.width * seen.height) / (all.width * all.height),
          letters: all.width,
          cut: words.filter((word) => word.left < seen.left - 1 || word.right > seen.right + 1 || word.top < seen.top - 1 || word.bottom > seen.bottom + 1).length,
          words: words.length,
        };
      });
  await expect.poll(async () => (await measure()).words).toBeGreaterThan(0);
  const trimmed = await measure();
  expect(trimmed.part).toBeLessThan(0.75);
  expect(trimmed.cut).toBe(0);
  await settings(page);
  await page.getByRole("switch", { name: "Trim empty edges" }).uncheck();
  await expect(row.locator('.pdf-trim[data-trimmed="true"]')).toHaveCount(0);
  const whole = await measure();
  expect(whole.part).toBeGreaterThan(0.98);
  // Taking the edges off is what makes the text bigger.
  expect(trimmed.letters).toBeGreaterThan(whole.letters * 1.05);
  await page.getByRole("switch", { name: "Trim empty edges" }).check();
  await expect(row.locator('.pdf-trim[data-trimmed="true"]').first()).toBeVisible();
});

test("pages turn warm when asked", async ({ page }) => {
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await expect(page.locator(".warm-page")).toHaveCount(0);
  await settings(page);
  await page.getByRole("region", { name: "Warm pages" }).getByRole("button", { name: "Always" }).click();
  await expect(page.locator(".warm-page")).toHaveCSS("mix-blend-mode", "multiply");
  await page.getByRole("region", { name: "Warm pages" }).getByRole("button", { name: "Off" }).click();
  await expect(page.locator(".warm-page")).toHaveCount(0);
});

test("a footnote opens over the page it is on", async ({ page }) => {
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Sea/);
  const chapter = page.frameLocator('.reader-container iframe:not([style*="hidden"])').first();
  const note = page.getByRole("dialog", { name: "Footnote" });
  await chapter.locator("sup a").first().click();
  await expect(note).toContainText("Measured at the harbour wall.");
  await expect(note).not.toContainText("1.");
  await note.getByRole("button", { name: "Close" }).click();
  await expect(note).toHaveCount(0);
  await chapter.locator('a[href="#n2"]').click();
  await expect(note.locator("p")).toHaveText("The tide turns twice a day.");
  await page.keyboard.press("Escape");
  await expect(note).toHaveCount(0);
  await expect(chapter.locator("sup a").first()).toBeInViewport();
});

test("the morning after a sleep timer there is a way back", async ({ page }) => {
  await openTitle(page, "Night Crossing", "Listen");
  await expect(page.getByRole("button", { name: "Play" }).or(page.getByRole("button", { name: "Pause" })).first()).toBeVisible();
  await expect(page).toHaveURL(/listen/);
  await page.evaluate(() => {
    // The middle of a book of three minutes: near enough wherever an earlier test left it.
    const to = 89_000;
    const editionId = location.hash.match(/listen\/([^/?]+)/)?.[1] ?? location.pathname.match(/listen\/([^/?]+)/)?.[1];
    localStorage.setItem("books.slept", JSON.stringify({ editionId, from: to - 120_000, to, at: Date.now() - 8 * 3_600_000 }));
  });
  await page.reload();
  const bar = page.getByRole("region", { name: "After the sleep timer" });
  await expect(bar.getByRole("button", { name: "Where I set it" })).toBeVisible();
  await bar.getByRole("button", { name: "Stay here" }).click();
  await expect(bar).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".player-tools")).toBeVisible();
  await expect(bar).toHaveCount(0);
});
