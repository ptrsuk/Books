import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { bookReady, openSheet, openTitle, showBars, signIn, test } from "./helpers";

// Every screen is run through axe (WCAG 2 A and AA: names, roles, contrast)
// in the light and the dark look. Book pages themselves are the publisher's
// and are left out; the bars and panels around them are checked.

async function check(page: Page, screen: string) {
  // A panel still fading in would be measured at half its contrast.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => null))));
  // Nothing may push the page wider than the screen: on a phone that shrinks everything.
  const [wide, screenWidth] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(wide, `${screen} is wider than the screen`).toBeLessThanOrEqual(screenWidth);
  // iOS Safari zooms in on a field with text under 16px and stays zoomed.
  const small = await page.evaluate(() =>
    matchMedia("(pointer: coarse)").matches
      ? [...document.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), select, textarea")]
          .filter((field) => parseFloat(getComputedStyle(field).fontSize) < 16)
          .map((field) => field.getAttribute("aria-label") ?? field.getAttribute("placeholder") ?? field.tagName)
      : [],
  );
  expect(small, `${screen} has fields under 16px on a touch screen`).toEqual([]);
  const found = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .exclude(".reader iframe")
    .exclude(".textLayer")
    .analyze();
  const faults = found.violations.flatMap((fault) =>
    fault.nodes.map((node) => `${fault.id}: ${node.target.join(" ")}\n    ${node.failureSummary?.split("\n").slice(1, 3).join(" ").trim().slice(0, 260)}`),
  );
  expect(faults, `${screen}:\n  ${faults.join("\n  ")}`).toEqual([]);
}

for (const look of ["light", "dark"] as const) {
  test.describe(`${look} look`, () => {
    test.use({ colorScheme: look });

    test("the library, a book's sheet, settings and stats pass the accessibility checks", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByLabel("User name")).toBeVisible();
      await check(page, "sign-in");
      await signIn(page);
      await expect(page.locator(".work").first()).toBeVisible();
      await check(page, "library");
      await openSheet(page, "The River Book");
      await check(page, "book sheet");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Settings" }).click();
      await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
      await check(page, "settings");
      await page.goto("/#/stats");
      await expect(page.getByRole("region", { name: "Totals" })).toBeVisible();
      await check(page, "stats");
      await page.goto("/#/notes");
      await expect(page.getByRole("heading", { name: "Highlights and notes" })).toBeVisible();
      await expect(page.locator(".notes .card").first()).toBeVisible();
      await check(page, "highlights and notes");
      await page.goto("/#/help/https");
      await expect(page.getByRole("heading", { name: "The easy way: Tailscale Serve" })).toBeVisible();
      await check(page, "help");
    });

    test("the readers and the player pass the accessibility checks", async ({ page }) => {
      await signIn(page);
      await openTitle(page, "The River Book", "Read");
      await bookReady(page);
      await showBars(page);
      await check(page, "book reader");
      await page.getByRole("button", { name: "Contents" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await check(page, "contents");
      await page.keyboard.press("Escape");
      await page.goto("/#/");
      await openTitle(page, "Field Notes", "Read");
      await expect(page.locator(".pdf-page canvas").first()).toBeVisible({ timeout: 30_000 });
      await check(page, "PDF reader");
      await page.goto("/#/");
      await openTitle(page, "Night Crossing", "Listen");
      await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
      await check(page, "player");
    });
  });
}

test("each page colour in the reader keeps its bars and panels readable", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  for (const colour of ["White", "Paper", "Sepia", "Green", "Gray", "Dark", "Black"]) {
    await page.keyboard.press("d");
    const panel = page.getByRole("dialog", { name: "Display settings" });
    await panel.getByRole("button", { name: colour, exact: true }).click();
    await check(page, `display settings on ${colour}`);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    // The page's own footer shows when the bars are away; the bars when they are up.
    await check(page, `footer on ${colour}`);
    await showBars(page);
    await check(page, `bars on ${colour}`);
  }
});

test("the keyboard alone opens a book, reaches the reader's bar and comes back", async ({ page, browserName }, info) => {
  test.skip(browserName === "webkit" || /phone|tablet/.test(info.project.name), "Tab stops at every control only on desktop Chromium and Firefox");
  await page.goto("/");
  await page.getByLabel("User name").focus();
  await page.keyboard.type(`reader-${info.project.name}`);
  await page.keyboard.press("Tab");
  await page.keyboard.type("correct-horse");
  await page.keyboard.press("Enter");
  const book = page.locator(".work", { hasText: "The River Book" });
  await expect(book).toBeVisible();

  // Tab reaches the book; Enter opens its sheet with the keyboard inside it.
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(book).toBeFocused({ timeout: 200 });
    // Tried again at once: the book sits after the bar's buttons and the titles before it.
  }).toPass({ timeout: 20_000, intervals: [20] });
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "The River Book" });
  await expect(sheet).toBeVisible();
  for (let press = 0; press < 25; press += 1) {
    await page.keyboard.press("Tab");
    expect(await sheet.evaluate((box) => box.contains(document.activeElement))).toBe(true);
  }
  // Escape closes it and the keyboard is back on the book.
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(book).toBeFocused();

  await page.keyboard.press("Enter");
  await sheet.getByRole("button", { name: /^(Read|Continue)$/ }).focus();
  await page.keyboard.press("Enter");
  await bookReady(page);
  await page.keyboard.press("ArrowRight");
  // M brings the bar up with the keyboard on its first button.
  await page.keyboard.press("m");
  await expect(page.getByRole("button", { name: "Back to the library" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("c");
  const contents = page.getByRole("dialog");
  await expect(contents).toBeVisible();
  await page.keyboard.press("Tab");
  expect(await contents.evaluate((box) => box.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(contents).toHaveCount(0);
  await page.keyboard.press("m");
  await page.keyboard.press("m");
  await expect(page.getByRole("button", { name: "Back to the library" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
});
