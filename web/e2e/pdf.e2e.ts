import { expect } from "@playwright/test";
import { openTitle, signIn, test } from "./helpers";

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await openTitle(page, "Field Notes", "Read");
  await expect(page.locator(".pdf-page canvas").first()).toBeVisible({ timeout: 30_000 });
});

test("shows the pages and jumps to one", async ({ page }) => {
  await expect(page.locator(".page-jump")).toContainText("of 14");
  const jump = page.getByLabel("Go to page");
  await jump.fill("5");
  await jump.press("Enter");
  await expect(page.locator('.pdf-page[data-page="5"] canvas')).toBeVisible();
  await expect(page.locator('.pdf-page[data-page="5"] .textLayer')).toContainText("Section 5");
});

test("finds words in the PDF and outlines them on their page", async ({ page }) => {
  await page.getByRole("button", { name: "Search in this book" }).click();
  await page.getByRole("searchbox").fill("section 9");
  const hits = page.locator(".search-panel .mark");
  await expect(hits).toHaveCount(1);
  await expect(hits.first()).toContainText("Page 9");
  await hits.first().click();
  await expect(page.locator('.pdf-page[data-page="9"] .pdf-found')).toBeVisible();
  await expect(page.locator('.pdf-page[data-page="9"] .pdf-found')).toBeInViewport();
});
