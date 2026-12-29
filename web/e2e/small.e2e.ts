import { expect, type Page } from "@playwright/test";
import { bookReady, openSheet, openTitle, showBars, signIn, test } from "./helpers";

// The smallest phones still in use are 320 points wide (iPhone SE, first
// generation, and any phone with the display zoomed). Every screen has to fit:
// nothing wider than the screen, and no button of a bar pushed off its edge.

test.use({ viewport: { width: 320, height: 568 } });

async function fits(page: Page, screen: string, bars: string) {
  // A panel that is still sliding in is not where it will be.
  await page.evaluate(() =>
    Promise.all(document.getAnimations().filter((each) => each.effect?.getComputedTiming().endTime !== Infinity).map((each) => each.finished.catch(() => {}))),
  );
  const found = await page.evaluate((selector) => {
    const width = window.innerWidth;
    const off: string[] = [];
    for (const bar of document.querySelectorAll(selector)) {
      for (const control of bar.querySelectorAll("button, input, select, a")) {
        const box = control.getBoundingClientRect();
        if (box.width === 0 || getComputedStyle(control).visibility === "hidden") continue;
        if (box.left < -0.5 || box.right > width + 0.5) {
          off.push(`${control.getAttribute("aria-label") ?? control.textContent?.trim().slice(0, 30)} (${Math.round(box.left)} to ${Math.round(box.right)})`);
        }
      }
    }
    return { wide: document.documentElement.scrollWidth, width, off };
  }, bars);
  expect(found.wide, `${screen} is wider than the screen`).toBeLessThanOrEqual(found.width);
  expect(found.off, `${screen} has controls off the edge`).toEqual([]);
}

test("the library, a book's sheet, highlights, settings and stats fit a 320-point phone", async ({ page }) => {
  await signIn(page);
  await expect(page.locator(".work").first()).toBeVisible();
  await fits(page, "library", ".topbar");
  // Every button of the bar can be reached: none sits under another.
  for (const name of ["Highlights and notes", "Reading stats", "Settings"]) {
    const button = page.getByRole("button", { name, exact: true });
    const box = (await button.boundingBox())!;
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x!, y!)?.closest("button")?.getAttribute("aria-label"),
      [box.x + box.width / 2, box.y + box.height / 2],
    );
    expect(hit, `the middle of "${name}"`).toBe(name);
  }
  // The search box is an icon's width until used, then takes the bar.
  const search = page.getByPlaceholder("Search");
  await search.click();
  await expect.poll(async () => (await search.boundingBox())!.width).toBeGreaterThan(220);
  await search.fill("river");
  await expect(page.locator(".work", { hasText: "The River Book" }).first()).toBeVisible();
  await fits(page, "library while searching", ".topbar");
  await search.fill("");
  await search.blur();

  await openSheet(page, "The River Book");
  await fits(page, "book sheet", ".sheet");
  await page.keyboard.press("Escape");

  await page.goto("/#/notes");
  await expect(page.getByRole("heading", { name: "Highlights and notes" })).toBeVisible();
  await fits(page, "highlights and notes", ".topbar, .notes-filters");
  await page.goto("/#/help/https");
  await expect(page.getByRole("heading", { name: "The easy way: Tailscale Serve" })).toBeVisible();
  await fits(page, "help", ".topbar, .help");
  await page.goto("/#/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Library" })).toBeVisible();
  await fits(page, "settings", ".topbar, .card");
  await page.goto("/#/stats");
  await expect(page.getByRole("region", { name: "Totals" })).toBeVisible();
  await fits(page, "stats", ".topbar, .stats");
});

test("the readers' bars and the player's buttons fit a 320-point phone", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await showBars(page);
  await fits(page, "book reader", ".reader-bar");
  await page.getByRole("button", { name: "Display settings" }).click();
  await expect(page.getByRole("dialog", { name: "Display settings" })).toBeVisible();
  await fits(page, "display settings", ".settings-drawer");
  await page.keyboard.press("Escape");

  await page.goto("/#/library");
  await openTitle(page, "Field Notes", "Read");
  await expect(page.locator(".pdf-page canvas:visible").first()).toBeVisible({ timeout: 30_000 });
  await fits(page, "PDF reader", ".reader-bar");
  for (const name of ["Contents", "Display settings"]) await expect(page.getByRole("button", { name, exact: true })).toBeInViewport();

  await page.goto("/#/library");
  await openTitle(page, "Night Crossing", "Listen");
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  await fits(page, "player", ".player-panel");
  for (const name of ["Previous chapter", "Next chapter"]) await expect(page.getByRole("button", { name })).toBeInViewport();
});
