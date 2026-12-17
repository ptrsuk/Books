import { expect } from "@playwright/test";
import { check } from "./axe";
import { openTitle, signIn, test } from "./helpers";

const seconds = (clock: string | null) => {
  const parts = (clock ?? "0:00").split(":").map(Number);
  return parts.reduce((total, part) => total * 60 + part, 0);
};

test("a moment in an audiobook is bookmarked, listed, played from and removed", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "Night Crossing", "Listen");
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  // Leave nothing from an earlier run.
  await page.getByRole("button", { name: "Chapters" }).click();
  const panel = page.getByRole("dialog", { name: "Chapters" });
  const stale = panel.getByRole("button", { name: /^Remove the bookmark/ });
  while ((await stale.count()) > 0) {
    const left = await stale.count();
    await stale.first().click();
    await expect(stale).toHaveCount(left - 1);
  }
  await page.keyboard.press("Escape");

  const clock = page.locator(".times span").first();
  await page.getByRole("button", { name: /^Forward \d+ seconds$/ }).click();
  const marked = seconds(await clock.textContent());
  await page.getByRole("button", { name: "Bookmark this moment" }).click();
  await expect(page.locator(".toast", { hasText: "Bookmarked at" })).toBeVisible();
  // The B key does the same, and Undo takes it back.
  await page.locator(".toast", { hasText: "Bookmarked at" }).getByRole("button", { name: "OK" }).click();
  await page.locator(".player-titles").click();
  await page.keyboard.press("b");
  await page.locator(".toast", { hasText: "Bookmarked at" }).getByRole("button", { name: "Undo" }).click();

  // Somewhere else, then back by the bookmark.
  await page.getByRole("button", { name: "Previous chapter" }).click();
  await page.getByRole("button", { name: "Chapters" }).click();
  await expect(panel.getByRole("heading", { name: "Bookmarks" })).toBeVisible();
  await check(page, "the chapters panel with a bookmark");
  await panel.getByRole("button", { name: /^Bookmark in / }).click();
  await expect(panel).toHaveCount(0);
  await expect.poll(async () => seconds(await clock.textContent())).toBe(marked);

  // It is with the highlights and notes too.
  await page.goto("/#/notes");
  await expect(page.getByRole("main")).toContainText("Night Crossing");

  await page.goBack();
  await expect(page.locator(".player-panel")).toBeVisible();
  await page.getByRole("button", { name: "Chapters" }).click();
  await panel.getByRole("button", { name: /^Remove the bookmark/ }).click();
  await expect(panel.getByRole("heading", { name: "Bookmarks" })).toHaveCount(0);
  await expect(page.locator(".toast", { hasText: "Bookmark removed" })).toBeVisible();
});

test("playing again after a long pause starts a few seconds earlier", async ({ page }) => {
  await page.addInitScript(() => {
    const real = Date.now.bind(Date);
    Date.now = () => real() + Number(sessionStorage.getItem("test.skew") ?? 0);
  });
  await signIn(page);
  await openTitle(page, "Night Crossing", "Listen");
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  const whole = page.getByRole("slider", { name: "Position in this chapter" });
  const at = async () => Number(await whole.inputValue());
  // Well into the chapter, so there is room to go back.
  // (Pressed again if the first press came before the audiobook was ready to move.)
  await expect(async () => {
    if ((await at()) < 20_000) await page.getByRole("button", { name: /^Forward \d+ seconds$/ }).click();
    expect(await at()).toBeGreaterThan(20_000);
  }).toPass({ timeout: 20_000 });
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  const started = await at();
  await expect.poll(at, { timeout: 20_000 }).toBeGreaterThan(started + 1000);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  const paused = await at();

  // A short pause changes nothing.
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  expect(await at()).toBeGreaterThanOrEqual(paused);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  const again = await at();

  // Twenty minutes later.
  await page.evaluate(() => sessionStorage.setItem("test.skew", String(20 * 60_000)));
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  const resumed = await at();
  expect(resumed).toBeLessThan(again - 9_000);
  expect(resumed).toBeGreaterThan(again - 16_000);
  await page.getByRole("button", { name: "Pause", exact: true }).click();

  // And not at all with the setting off.
  await page.getByRole("button", { name: /speed$/ }).click();
  await page.getByRole("checkbox", { name: /Go back a little after a pause/ }).uncheck();
  await page.keyboard.press("Escape");
  const before = await at();
  await page.evaluate(() => sessionStorage.setItem("test.skew", String(60 * 60_000)));
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  expect(await at()).toBeGreaterThanOrEqual(before);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByRole("button", { name: /speed$/ }).click();
  await page.getByRole("checkbox", { name: /Go back a little after a pause/ }).check();
});
