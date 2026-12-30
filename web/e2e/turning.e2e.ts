import { expect, type Page } from "@playwright/test";
import { bookReady, goToChapter, openTitle, showBars, signIn, test } from "./helpers";

// Swiping pages, sideways or down. Only Chromium lets a test move a real finger.

test.beforeEach(async ({ page }) => {
  test.skip(test.info().project.name !== "phone-chromium", "needs a finger");
  await signIn(page);
});

async function choose(page: Page, way: "Swipe down" | "Swipe sideways") {
  await showBars(page);
  await page.getByRole("button", { name: "Display settings" }).click();
  await page.getByRole("button", { name: way }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

async function swipe(page: Page, across: number, down: number, letGo = true) {
  const { width, height } = page.viewportSize()!;
  const [x, y] = [width / 2 - across / 2, height / 2 - down / 2];
  const finger = await page.context().newCDPSession(page);
  await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let part = 1; part <= 6; part++) {
    await finger.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (across * part) / 6, y: y + (down * part) / 6 }] });
  }
  const lift = () => finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  if (letGo) await lift();
  return lift;
}

test("a PDF page follows the finger and turns, sideways or down", async ({ page }) => {
  await openTitle(page, "Field Notes", "Read");
  await expect(page.locator(".pdf-page canvas:visible").first()).toBeVisible({ timeout: 30_000 });
  const jump = page.getByLabel("Go to page");
  await jump.fill("5");
  await jump.press("Enter");
  const row = page.locator('.pdf-row:not([data-away="true"])');
  const shown = () => row.locator(".pdf-page").first().getAttribute("data-page");
  await expect.poll(shown).toBe("5");

  await swipe(page, -180, 0);
  await expect.poll(shown).toBe("6");
  await swipe(page, 180, 0);
  await expect.poll(shown).toBe("5");
  // The way that is not chosen does nothing.
  await swipe(page, 0, -200);
  await page.waitForTimeout(500);
  expect(await shown()).toBe("5");

  // Held half-way, the page is where the finger is; it goes back if it is not turned.
  const lift = await swipe(page, -40, 0, false);
  await expect.poll(() => row.evaluate((each) => each.style.translate)).toMatch(/^-(3\d|40)/);
  await lift();
  await expect.poll(() => row.evaluate((each) => each.style.translate)).toBe("");
  expect(await shown()).toBe("5");

  await choose(page, "Swipe down");
  await swipe(page, 0, -200);
  await expect.poll(shown).toBe("6");
  await swipe(page, 0, 200);
  await expect.poll(shown).toBe("5");
  await swipe(page, -180, 0);
  await page.waitForTimeout(500);
  expect(await shown()).toBe("5");
});

test("a book's pages turn with a swipe up once that is chosen", async ({ page }) => {
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 3\./);
  await choose(page, "Swipe down");
  const at = () =>
    page.locator("iframe.readium-navigator-iframe:visible").first().evaluate((each) => (each as HTMLIFrameElement).contentDocument!.scrollingElement!.scrollLeft);
  await expect.poll(at).toBe(0);
  await swipe(page, 0, -220);
  await expect.poll(at).toBeGreaterThan(100);
  await swipe(page, 0, 220);
  await expect.poll(at).toBe(0);
  // Down is down: going sideways moves nothing.
  await swipe(page, -180, 0);
  await page.waitForTimeout(500);
  expect(await at()).toBe(0);
  // The bars have not come up: a swipe is not a tap.
  await expect(page.locator(".reader")).toHaveAttribute("data-chrome", "false");
});

test("a chapter that scrolls goes only up and down", async ({ page }) => {
  // Chosen before the book opens: Readium throws, harmlessly, in a page it is taking away.
  await page.addInitScript(() => localStorage.setItem("books.reader", JSON.stringify({ scroll: true })));
  await page.reload();
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 3\./);
  const frame = page.locator("iframe.readium-navigator-iframe:visible").first();
  // Something wider than the screen, as a badly made book has.
  const at = () =>
    frame.evaluate((each) => {
      const { scrollingElement, body } = (each as HTMLIFrameElement).contentDocument!;
      return [scrollingElement!.scrollLeft, body.scrollLeft, scrollingElement!.scrollTop];
    });
  await frame.evaluate((each) => {
    const page = (each as HTMLIFrameElement).contentDocument!;
    const wide = page.createElement("div");
    wide.style.cssText = "width: 1500px; height: 40px; max-width: none";
    page.body.prepend(wide);
  });
  await swipe(page, -220, 0);
  await page.waitForTimeout(500);
  expect((await at()).slice(0, 2)).toEqual([0, 0]);
  await swipe(page, 0, -220);
  await expect.poll(async () => (await at())[2]).toBeGreaterThan(100);
  expect((await at()).slice(0, 2)).toEqual([0, 0]);
});

test("a swipe goes from one screen of the app to the next", async ({ page }) => {
  const here = (name: string) => expect(page.getByRole("navigation", { name: "Main" }).locator('[aria-current="page"]')).toHaveText(name, { timeout: 3000 });
  await page.goto("/#/");
  await here("Home");
  await swipe(page, 180, 0);
  await here("Home");
  await swipe(page, -180, 0);
  await here("Library");
  // Going down the list is not going sideways.
  await swipe(page, -20, -220);
  await here("Library");
  await swipe(page, -180, 0);
  await here("Notes");
  await swipe(page, -180, 0);
  await here("Stats");
  await swipe(page, -180, 0);
  await here("Stats");
  // The chart of the year goes first, as far as it has more to show.
  await expect(async () => {
    await swipe(page, 180, 0);
    await here("Notes");
  }).toPass({ timeout: 25_000 });
});

test("a book's page opens out of its cover and goes back into it", async ({ page }) => {
  await page.goto("/#/library");
  const cover = page.locator("main [data-cover]").first();
  await cover.waitFor();
  await page.evaluate(() => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
    const start = document.startViewTransition?.bind(document);
    if (start) document.startViewTransition = ((change: () => void) => (seen.push("moved"), start(change))) as typeof document.startViewTransition;
  });
  await cover.click();
  await expect(page.locator(".sheet [data-cover]")).toBeVisible();
  await page.locator(".sheet .close").click();
  await expect(page.locator(".sheet")).toHaveCount(0);
  await expect(cover).toBeVisible();
  // Nothing of the movement is left behind.
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-cover]")].filter((each) => each.style.viewTransitionName).length)).toBe(0);
  if (await page.evaluate(() => "startViewTransition" in document)) expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(["moved", "moved"]);
});

test("going elsewhere while a book's page opens ends up elsewhere", async ({ page }) => {
  await page.goto("/#/library");
  const cover = page.locator("main [data-cover]").first();
  await cover.waitFor();
  const id = await cover.getAttribute("data-cover");
  await page.evaluate((work) => {
    window.location.hash = `#/work/${work}`;
    setTimeout(() => (window.location.hash = "#/notes"), 1);
  }, id);
  await page.waitForTimeout(1200);
  await expect(page.getByRole("heading", { name: "Highlights and notes" })).toBeVisible();
  await expect(page.locator(".sheet")).toHaveCount(0);
});
