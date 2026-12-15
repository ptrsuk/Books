import { expect, type Frame, type Page } from "@playwright/test";

export async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("User name").fill("reader");
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

/** Opens a title's sheet in the library. */
export async function openSheet(page: Page, title: string) {
  const sheet = page.getByRole("dialog", { name: title });
  // Coming back from a book lands on its sheet, so it may be open already.
  await expect(page.locator(".work").first()).toBeVisible();
  if (!(await sheet.isVisible())) await page.locator(".work", { hasText: title }).first().click();
  await expect(sheet).toBeVisible();
}

/** Opens a title from the library with the sheet's Read or Listen button. */
export async function openTitle(page: Page, title: string, how: "Read" | "Listen") {
  await openSheet(page, title);
  // Once a title has been started, its button reads Continue or Resume.
  const name = how === "Read" ? /^(Read|Continue)$/ : /^(Listen|Resume)$/;
  await page.getByRole("dialog", { name: title }).getByRole("button", { name }).click();
}

export async function bookReady(page: Page) {
  await expect(page.locator(".reader-loading")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator(".reader iframe").first()).toBeAttached();
}

/** The reader's top bar hides while reading; a tap in the middle of the page brings it back. */
export async function showBars(page: Page) {
  const bar = page.locator(".reader-bar.top");
  if ((await bar.getAttribute("data-visible")) === "true") return;
  const size = page.viewportSize()!;
  await page.mouse.click(size.width / 2, size.height / 2);
  await expect(bar).toHaveAttribute("data-visible", "true");
}

export async function goToChapter(page: Page, name: RegExp) {
  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("dialog").getByRole("button", { name }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

/** The frame showing the page of the book that is on screen, and a paragraph fully in view in it. */
async function paragraphOnScreen(page: Page): Promise<{ x: number; y: number; width: number }> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    for (const frame of page.frames() as Frame[]) {
      if (frame === page.mainFrame()) continue;
      const element = await frame.frameElement().catch(() => null);
      const outer = await element?.boundingBox();
      if (!element || !outer || !(await element.isVisible())) continue;
      const view = page.viewportSize()!;
      const inner = await frame
        .evaluate(
          ([left, top, width, height]) => {
            for (const paragraph of document.querySelectorAll("p")) {
              // The first line of the paragraph, wherever its column is.
              const line = paragraph.getClientRects()[0];
              if (!line) continue;
              const x = left! + line.left;
              const y = top! + line.top;
              if (x >= 0 && x + line.width <= width! && y > 90 && y + line.height < height! - 120 && line.width > 120) {
                return { x: line.left, y: line.top + line.height / 2, width: line.width };
              }
            }
            return null;
          },
          [outer.x, outer.y, view.width, view.height],
        )
        .catch(() => null);
      if (inner) return { x: outer.x + inner.x, y: outer.y + inner.y, width: inner.width };
    }
    await page.waitForTimeout(250);
  }
  throw new Error("No paragraph of the book is on screen.");
}

/** Drags across the start of a paragraph on screen, as a reader selecting a few words would. */
export async function selectWords(page: Page) {
  const line = await paragraphOnScreen(page);
  const from = line.x + 6;
  const to = line.x + Math.min(line.width - 6, 180);
  await page.mouse.move(from, line.y);
  await page.mouse.down();
  await page.mouse.move((from + to) / 2, line.y, { steps: 6 });
  await page.mouse.move(to, line.y, { steps: 6 });
  await page.mouse.up();
}
