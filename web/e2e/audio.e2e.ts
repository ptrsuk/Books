import { expect, test } from "@playwright/test";
import { openTitle, signIn } from "./helpers";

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
  const first = await chapter.textContent();
  await page.getByRole("button", { name: "Next chapter" }).click();
  await expect(chapter).not.toHaveText(first ?? "");
});
