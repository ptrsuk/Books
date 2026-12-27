import { expect, type Page } from "@playwright/test";
import { bookReady, expectInBook, goToChapter, openSheet, openTitle, showBars, signIn, test } from "./helpers";

// How the page looks, the way back after a jump, and one place for a book that is there as an EPUB and as a PDF.

const pageOn = async (page: Page) => Number(/Page (\d+)/.exec((await page.locator(".reader-foot").textContent()) ?? "")?.[1]);
const wide = (page: Page) => page.viewportSize()!.width >= 1000;

async function display(page: Page) {
  await page.keyboard.press("d");
  const panel = page.getByRole("dialog", { name: "Display settings" });
  await expect(panel).toBeVisible();
  return panel;
}

test("pages come in the reader's own colours, on paper, with the small print they want", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  let panel = await display(page);
  await panel.getByRole("button", { name: "Mine", exact: true }).click();
  await panel.getByLabel("Page colour").fill("#203040");
  await expect(panel.getByText("These two colours are close together")).toBeVisible();
  await panel.getByLabel("Text colour").fill("#f0e0d0");
  await expect(panel.getByText("These two colours are close together")).toHaveCount(0);
  await panel.getByRole("button", { name: "Linen" }).click();
  await panel.getByLabel("Top").selectOption({ label: "Book title" });
  await panel.getByLabel("Bottom left").selectOption({ label: "Clock" });
  await panel.getByLabel("Bottom right").selectOption({ label: "How far through" });
  await page.keyboard.press("Escape");

  const reader = page.locator(".reader");
  await expect(reader).toHaveCSS("background-color", "rgb(32, 48, 64)");
  await expect(reader).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".page-texture")).toHaveAttribute("data-texture", "linen");
  await expect(page.locator(".page-line")).toHaveText("The River Book");
  await expect(page.locator(".reader-foot span").first()).toHaveText(/\d:\d\d/);
  await expect(page.locator(".reader-foot span").last()).toHaveText(/^\d+%$/);
  // The paper does not get in the way of a finger.
  await showBars(page);

  // The same in the settings of the whole app, with a sample to see it on.
  await page.goto("#/settings");
  const card = page.getByRole("region", { name: "Reading" });
  await expect(card.getByRole("img", { name: "A sample page" })).toHaveCSS("background-color", "rgb(32, 48, 64)");
  await card.getByRole("button", { name: "Change" }).click();
  panel = page.getByRole("dialog", { name: "Display settings" });
  await panel.getByRole("button", { name: "Sky", exact: true }).click();
  await expect(panel.getByText("Only for this book")).toHaveCount(0);
  await expect(card.getByRole("img", { name: "A sample page" })).toHaveCSS("background-color", "rgb(221, 233, 244)");
});

test("one book can have a look of its own", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  let panel = await display(page);
  await panel.getByLabel("Only for this book").check();
  await panel.getByRole("button", { name: "Plum", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader")).toHaveCSS("background-color", "rgb(43, 26, 34)");
  await showBars(page);
  await page.getByRole("button", { name: "Back to the library" }).click();
  await page.getByRole("dialog", { name: "The River Book" }).getByRole("button", { name: "Close" }).click();
  await openTitle(page, "Two Paths", "Read");
  await bookReady(page);
  await expect(page.locator(".reader")).not.toHaveCSS("background-color", "rgb(43, 26, 34)");
  await showBars(page);
  await page.getByRole("button", { name: "Back to the library" }).click();
  await page.getByRole("dialog", { name: "Two Paths" }).getByRole("button", { name: "Close" }).click();
  await page.reload();
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await expect(page.locator(".reader")).toHaveCSS("background-color", "rgb(43, 26, 34)");
  panel = await display(page);
  await panel.getByLabel("Only for this book").uncheck();
  await expect(page.locator(".reader")).not.toHaveCSS("background-color", "rgb(43, 26, 34)");
});

test("after a jump there is a way back", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 2\./);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(900);
  const before = await pageOn(page);
  await goToChapter(page, /Chapter 5\./);
  await expect.poll(() => pageOn(page)).toBeGreaterThan(before + 5);
  // Turning pages leaves it there: it is still the way back to where they were reading.
  await page.keyboard.press("ArrowRight");
  // The first jump of the test, to chapter 2, was from the start of the book: still offered.
  const back = page.getByRole("button", { name: /^Back to page/ });
  await expect(back).toBeVisible();
  const home = Number(/\d+/.exec((await back.textContent())!)![0]);
  expect(home).toBeLessThanOrEqual(before);
  await back.click();
  await expect.poll(() => pageOn(page)).toBe(home);
  await expect(back).toHaveCount(0);

  // A link in the book is a jump as well, and it can be waved away.
  await goToChapter(page, /Chapter 6\./);
  await page.getByRole("button", { name: "Stay here" }).click();
  await expect(back).toHaveCount(0);
  await expectInBook(page, /Chapter 6\./);
});

test("the contents stay open beside the page", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 3\./);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(900);
  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  const pin = page.getByRole("button", { name: "Keep open beside the page" });
  if (!wide(page)) return void (await expect(pin).toHaveCount(0));
  await pin.click();
  const beside = page.locator(".drawer.beside");
  await expect(beside.locator('[aria-current="true"]')).toContainText("Chapter 3.");
  await expect(beside.getByRole("button", { name: /Chapter 4\./ }).locator("small")).toHaveText(/^\d+$/);
  // Nothing of the page is under it.
  const list = (await beside.boundingBox())!;
  const reader = (await page.locator(".reader-stage").boundingBox())!;
  expect(reader.x).toBeGreaterThanOrEqual(list.x + list.width - 1);
  await page.waitForTimeout(900);
  await beside.getByRole("button", { name: /Chapter 4\./ }).click();
  await expectInBook(page, /Chapter 4\./);
  await expect(beside.locator('[aria-current="true"]')).toContainText("Chapter 4.");
  await page.reload();
  await bookReady(page);
  await expect(beside).toBeVisible();
  await beside.getByRole("button", { name: "Close the contents" }).click();
  await expect(beside).toHaveCount(0);
});

test("the EPUB and the PDF of a book are one book, at one place", async ({ page }) => {
  await signIn(page);
  await openSheet(page, "Two Paths");
  const sheet = page.getByRole("dialog", { name: "Two Paths" });
  // One button to read it, and the PDF a step away.
  await expect(sheet.getByRole("button", { name: /^(Read|Continue)$/ })).toHaveCount(1);
  await sheet.getByRole("button", { name: /^(Read|Continue)$/ }).click();
  await bookReady(page);
  await goToChapter(page, /Ridge/);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(1500);
  await showBars(page);
  await page.getByRole("button", { name: "Back to the library" }).click();

  await openSheet(page, "Two Paths");
  await sheet.getByRole("button", { name: /Other versions/ }).click();
  // Both say how far along the book is.
  const shares = sheet.locator(".edition .what b");
  await expect(shares).toHaveCount(2);
  const [one, other] = (await shares.allTextContents()).map((text) => /\d+%/.exec(text)?.[0]);
  expect(one).toBeTruthy();
  expect(other).toBe(one);
  await sheet.getByRole("button", { name: "Continue" }).last().click();
  const toast = page.locator(".toast");
  await expect(toast).toContainText("Carrying on from the page you were reading in the book");
  // Read at once: the toast leaves by itself.
  expect(await toast.allTextContents()).not.toContain("guess");
  await expect(page.locator(".pdf-page canvas").locator("visible=true").first()).toBeVisible();
  // The very chapter, by the PDF's own contents.
  await expect(page.locator(".reader-foot span").first()).toHaveText("Ridge");
});
