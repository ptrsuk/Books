import { expect, type Page } from "@playwright/test";
import { openTitle, quietVoice, showBars, signIn, test } from "./helpers";

/** The words washed as being read out, and whether they start on the screen. */
const voice = (page: Page, kind = "voice") =>
  Promise.all(
    page.frames().map((frame) =>
      frame
        .evaluate((kind) => {
          const element = window.frameElement as HTMLElement | null;
          if (!element || element.style.visibility === "hidden") return null;
          const mark = (CSS as unknown as { highlights?: Map<string, Set<Range>> }).highlights?.get(`earmark-${kind}`);
          const range = mark && [...mark][0];
          if (!range) return null;
          const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
          return { text: range.toString().replace(/\s+/g, " "), seen: boxes.some((box) => box.left >= -1 && box.left < innerWidth) };
        }, kind)
        .catch(() => null),
    ),
  ).then((all) => all.find(Boolean) ?? null);

const said = (page: Page) => page.evaluate(() => (window as unknown as { said: string[] }).said);

test("a book with no audiobook is read out by the device, page after page", async ({ page }) => {
  await quietVoice(page);
  await signIn(page);
  await openTitle(page, "Field Notes", "Read");
  await expect(page.locator(".pdf-page canvas:visible").first()).toBeVisible({ timeout: 30_000 });
  await showBars(page);
  const jump = page.getByLabel("Go to page");
  await jump.fill("3");
  await jump.press("Enter");
  await page.getByRole("button", { name: "Read aloud from this page" }).click();
  const bar = page.getByRole("region", { name: "Reading aloud" });
  await expect(bar).toBeVisible();
  await expect.poll(async () => (await said(page)).slice(0, 2)).toEqual(["usual 1: Section 3", expect.stringMatching(/^usual 1: Field notes on the quiet habits/)]);
  await expect(page.locator('.pdf-page[data-page="3"] .pdf-wash[data-kind="voice"]').first()).toBeVisible();

  await bar.getByRole("combobox", { name: "Speed" }).selectOption("1.5");
  await bar.getByRole("combobox", { name: "Voice" }).selectOption("Ben");
  await expect.poll(async () => (await said(page)).at(-1)).toMatch(/^Ben 1.5: /);
  // On to the next page by itself.
  await expect(page.locator('.pdf-page[data-page="4"] .pdf-wash[data-kind="voice"]').first()).toBeInViewport({ timeout: 20_000 });
  await bar.getByRole("button", { name: "Pause reading aloud" }).click();
  const before = (await said(page)).length;
  await page.waitForTimeout(700);
  expect((await said(page)).length).toBe(before);
  await bar.getByRole("button", { name: "Stop reading aloud" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.locator(".pdf-wash")).toHaveCount(0);
});

test("the sentence and the word being read out are marked in an ebook", async ({ page }) => {
  await quietVoice(page);
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  const words = page.frameLocator('.reader-container iframe:not([style*="hidden"])').first().locator("body");
  await expect(words).toBeVisible({ timeout: 30_000 });
  await showBars(page);
  await page.getByRole("button", { name: "Read aloud from this page" }).click();
  await expect.poll(async () => (await said(page)).length).toBeGreaterThan(2);
  await expect
    .poll(async () => {
      const [sentence, word] = [await voice(page), await voice(page, "word")];
      return Boolean(sentence && word && word.text && sentence.text.includes(word.text) && word.text.length < sentence.text.length);
    })
    .toBe(true);
});
