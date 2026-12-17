import { expect } from "@playwright/test";
import { openTitle, signIn, test } from "./helpers";

const seconds = (clock: string | null) => {
  const [minutes, rest] = (clock ?? "0:00").split(":");
  return Number(minutes) * 60 + Number(rest);
};

for (const [title, kind] of [
  ["A Long Walk", "MP3 tracks"],
  ["Night Crossing", "one M4B file"],
] as const) {
  test(`plays an audiobook (${kind})`, async ({ page }) => {
    await signIn(page);
    await openTitle(page, title, "Listen");
    await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
    const clock = page.locator(".times span").first();
    const start = seconds(await clock.textContent());
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
    await expect.poll(async () => seconds(await clock.textContent()), { timeout: 20_000 }).toBeGreaterThan(start + 1);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  });
}

test("moves between chapters", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "Night Crossing", "Listen");
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  const chapter = page.locator(".chapter-name");
  await expect(chapter).not.toHaveText("");
  const first = (await chapter.textContent()) ?? "";
  // An earlier run may have left this book in its last chapter.
  const next = page.getByRole("button", { name: "Next chapter" });
  if (await next.isEnabled()) await next.click();
  else {
    // The first press may only go back to the start of this chapter.
    await page.getByRole("button", { name: "Previous chapter" }).click();
    await page.getByRole("button", { name: "Previous chapter" }).click();
  }
  await expect(chapter).not.toHaveText(first);
});

test("skip silence hurries through a long pause and still plays the sound", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "Quiet Hours", "Listen");
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: /speed$/ }).click();
  const panel = page.getByRole("dialog", { name: "Playback speed" });
  await panel.getByLabel(/Skip silence/).check();
  // Escape closes the panel from wherever in it the keyboard is, the switch included.
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  const clock = page.locator(".times span").first();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  // Three seconds of tone, then 24 of silence: at the ordinary speed the clock
  // would read about 0:12 after twelve seconds. Hurried, it is past the pause's end.
  // (Twenty seconds allowed: Safari on a slow machine takes a few to start, and unhurried
  // the clock would still be short of 0:24 by then.)
  await expect.poll(async () => seconds(await clock.textContent()), { timeout: 20_000 }).toBeGreaterThan(24);
});

test("playing runs on from one file of an audiobook into the next", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await openTitle(page, "A Long Walk", "Listen");
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  const chapter = page.locator(".chapter-name");
  // To the start of the first file, wherever an earlier test left the book.
  await expect(async () => {
    await page.getByRole("button", { name: "Previous chapter" }).click();
    await expect(chapter).toHaveText("Part 1", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  // The start of the second file, then back a little: the last seconds of the first.
  await page.getByRole("button", { name: "Next chapter" }).click();
  await expect(chapter).toHaveText("Part 2");
  await page.getByRole("button", { name: /^Back \d+ seconds$/ }).click();
  await expect(chapter).toHaveText("Part 1");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  // It reaches the end of the file and carries on by itself.
  await expect(chapter).toHaveText("Part 2", { timeout: 45_000 });
  const whole = page.locator(".times .whole");
  const clock = page.locator(".times span").first();
  const at = seconds(await clock.textContent());
  await expect.poll(async () => seconds(await clock.textContent()), { timeout: 15_000 }).toBeGreaterThan(at + 1);
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(whole).not.toHaveText("");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
});
