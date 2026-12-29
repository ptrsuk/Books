import { expect } from "@playwright/test";
import { bookReady, chapterFont, expectInBook, letterHeight, rootStyle, goToChapter, openTitle, selectWords, showBars, signIn, test } from "./helpers";

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
});

test("opens a chapter from the contents and comes back to it", async ({ page }) => {
  await goToChapter(page, /Chapter 3\./);
  await expectInBook(page, /Chapter 3\. The Mill/);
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

test("picking the chapter being read goes back to its start", async ({ page }) => {
  await goToChapter(page, /Chapter 4\./);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(800);
  await goToChapter(page, /Chapter 4\./);
});

test("typography settings change the page", async ({ page }) => {
  await goToChapter(page, /Chapter 2\./);
  const sizeOf = () => letterHeight(page);
  const before = await sizeOf();
  const sizeBefore = await rootStyle(page, "--USER__fontSize");
  await showBars(page);
  await page.getByRole("button", { name: "Display settings" }).click();
  await page.getByRole("button", { name: "Larger text" }).click();
  await page.getByRole("button", { name: "Larger text" }).click();
  // The setting reaches the book in every browser.
  await expect.poll(() => rootStyle(page, "--USER__fontSize")).not.toBe(sizeBefore);
  // On iPhone and iPad Readium sizes text by a rule only real iOS obeys, so
  // the drawn size is checked everywhere else.
  if (!/iPhone|iPad/.test(await page.evaluate(() => navigator.userAgent))) {
    await expect.poll(sizeOf).toBeGreaterThan(before);
  }
  await page.getByRole("button", { name: "Slate", exact: true }).click();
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
  await expect(marks.filter({ hasText: "Estuary" }).first()).toBeVisible();
  // Delete it, and any a failed earlier attempt left.
  for (let left = await marks.count(); left > 0; left -= 1) {
    await marks.first().getByRole("button", { name: "Delete highlight" }).click();
    await expect(marks).toHaveCount(left - 1);
  }
});

test("a highlight can run over the page, changes colour, and comes back when its deletion is undone", async ({ page }) => {
  await goToChapter(page, /Chapter 3\./);
  await page.waitForTimeout(800);
  await selectWords(page);
  const bar = page.getByRole("toolbar", { name: "Selected text" });
  await expect(bar).toBeVisible();
  // A drag stops at the edge of the page; this carries the selection on to the foot of the next one.
  await bar.getByRole("button", { name: "Continue onto the next page" }).click();
  await expect(page.locator(".page-line")).toContainText("Chapter 3.");
  await expect(bar).toBeVisible();
  await page.waitForTimeout(600);
  await bar.getByRole("button", { name: "Highlight blue" }).click();
  await expect(page.getByRole("toolbar")).toHaveCount(0);

  // On a phone the page is now one highlight from top to bottom. A tap on it brings its
  // bar; a second tap brings the reader's, which there is nowhere else to tap for.
  // (On a wide screen the middle is the gap between two columns, and one tap does.)
  const size = page.viewportSize()!;
  const top = page.locator(".reader-bar.top");
  if ((await top.getAttribute("data-visible")) === "true") await page.keyboard.press("m");
  await expect(top).toHaveAttribute("data-visible", "false");
  await page.mouse.click(size.width / 2, size.height / 2);
  const own = page.getByRole("toolbar", { name: "Highlight" });
  const onHighlight = await own.waitFor({ timeout: 1500 }).then(
    () => true,
    () => false,
  );
  if (onHighlight) {
    await page.waitForTimeout(300);
    await page.mouse.click(size.width / 2, size.height / 2);
    await expect(top).toHaveAttribute("data-visible", "true");
    await expect(page.getByRole("toolbar")).toHaveCount(0);
  } else await showBars(page);

  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("button", { name: "Highlights" }).click();
  const marks = page.locator(".marks li");
  await expect(marks).toHaveCount(1);
  // More than a page of words: the paragraphs on the first page from the selection on, and all of the next.
  const quote = await marks.first().locator("q").innerText();
  expect(quote.split(/\s+/).length).toBeGreaterThan(120);

  // Deleting offers to put it back for a few seconds.
  await marks.first().getByRole("button", { name: "Delete highlight" }).click();
  await expect(marks).toHaveCount(0);
  const toast = page.locator(".toast", { hasText: "Highlight deleted" });
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(marks).toHaveCount(1);
  await expect(toast).toHaveCount(0);

  // The test ends here, so it waits for the server to hear of the deletion: the next test starts in a fresh browser.
  const told = page.waitForResponse((answer) => answer.url().includes("/api/sync/push") && answer.ok());
  await marks.first().getByRole("button", { name: "Delete highlight" }).click();
  await expect(marks).toHaveCount(0);
  await told;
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
  await expectInBook(page, "kingfisher's crooked post");
});

test("a ready-made style sets the text, and the reader's own can be saved", async ({ page }) => {
  await goToChapter(page, /Chapter 2\./);
  await showBars(page);
  await page.getByRole("button", { name: "Display settings" }).click();
  const styles = page.getByRole("region", { name: "Style" });
  // The names of chapters come in Earmark's lettering, and can be put back.
  await expect(styles.getByRole("button", { name: "Earmark" })).toHaveAttribute("aria-pressed", "true");
  const lettering = () => chapterFont(page);
  await expect.poll(lettering).toContain("Earmark Title");
  await styles.getByRole("button", { name: "Book's own" }).click();
  await expect.poll(lettering).not.toContain("Earmark Title");

  await styles.getByRole("button", { name: "Comfortable" }).click();
  await expect(styles.getByRole("button", { name: "Comfortable" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => rootStyle(page, "--USER__fontFamily")).toContain("Literata");
  await expect.poll(() => rootStyle(page, "--USER__lineHeight")).toBe("1.6");

  // Changing anything by hand leaves the style, and the result can be kept as "Mine".
  await page.getByRole("button", { name: "Larger text" }).click();
  await expect(styles.getByRole("button", { name: "Comfortable" })).toHaveAttribute("aria-pressed", "false");
  await styles.getByRole("button", { name: "Save as Mine" }).click();
  await expect(styles.getByRole("button", { name: "Mine", exact: true })).toHaveAttribute("aria-pressed", "true");

  await styles.getByRole("button", { name: "Book's own" }).click();
  await expect.poll(() => rootStyle(page, "--USER__fontFamily")).not.toContain("Literata");
  await styles.getByRole("button", { name: "Mine", exact: true }).click();
  await expect.poll(() => rootStyle(page, "--USER__fontFamily")).toContain("Literata");
  await styles.getByRole("button", { name: "Book's own" }).click();
});
