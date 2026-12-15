import { expect, test } from "@playwright/test";
import { bookReady, goToChapter, openTitle, selectWords, showBars, signIn } from "./helpers";

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
});

test("opens a chapter from the contents and comes back to it", async ({ page }) => {
  await goToChapter(page, /Chapter 3\./);
  await expect(page.frameLocator(".reader iframe >> visible=true").first().getByRole("heading", { name: /The Mill/ })).toBeVisible();
  // Turn a page so the place is saved as the reader's own move.
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(1500);
  await showBars(page);
  await page.getByRole("button", { name: "Back to the library" }).click();
  await expect(page.locator(".work").first()).toBeVisible();

  await page.reload();
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await expect(page.getByRole("dialog").locator('[aria-current="true"]')).toContainText("Chapter 3.");
});

test("typography settings change the page", async ({ page }) => {
  await goToChapter(page, /Chapter 2\./);
  const frame = page.frameLocator(".reader iframe >> visible=true").first();
  const sizeOf = () =>
    // The height of a line of text as drawn, however the reader scales it.
    frame.locator("p").first().evaluate((paragraph) => paragraph.getClientRects()[0]?.height ?? 0);
  const before = await sizeOf();
  await showBars(page);
  await page.getByRole("button", { name: "Display settings" }).click();
  await page.getByRole("button", { name: "Larger text" }).click();
  await page.getByRole("button", { name: "Larger text" }).click();
  await expect.poll(sizeOf).toBeGreaterThan(before);
  await page.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(page.locator(".reader")).toHaveAttribute("data-theme", "dark");
});

test("highlights text, lists it and deletes it", async ({ page }) => {
  await goToChapter(page, /Chapter 5\./);
  await page.waitForTimeout(800);
  await selectWords(page);
  await page.getByRole("button", { name: "Highlight green" }).click();
  await expect(page.getByRole("toolbar")).toHaveCount(0);

  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("button", { name: "Highlights" }).click();
  const marks = page.locator(".marks li");
  await expect(marks).toHaveCount(1);
  await expect(marks.first()).toContainText("Estuary");
  await marks.first().getByRole("button", { name: "Delete highlight" }).click();
  await expect(marks).toHaveCount(0);
});

test("finds a phrase in the book and goes to it", async ({ page }) => {
  await showBars(page);
  await page.getByRole("button", { name: "Search in this book" }).click();
  await page.getByRole("searchbox").fill("kingfisher's crooked");
  const hits = page.locator(".search-panel .mark");
  await expect(hits).toHaveCount(1);
  await expect(hits.first()).toContainText("Marsh");
  await hits.first().click();
  await expect(page.locator(".search-panel")).toHaveCount(0);
  await expect(
    page.frameLocator(".reader iframe >> visible=true").first().getByText("kingfisher's crooked post"),
  ).toBeVisible();
});
