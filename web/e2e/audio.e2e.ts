import { expect } from "@playwright/test";
import { openTitle, signIn, test, userFor } from "./helpers";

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
  const chapter = page.locator(".player-titles h1");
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
  const chapter = page.locator(".player-titles h1");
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

test("a sleep timer keeps to its chapter, and one that ran out in a pause stops nothing", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "A Long Walk", "Listen");
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  const chapter = page.locator(".player-titles h1");
  await expect(async () => {
    await page.getByRole("button", { name: "Previous chapter" }).click();
    await expect(chapter).toHaveText("Part 1", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  const clock = page.locator(".times span").first();
  const playing = page.getByRole("button", { name: "Pause", exact: true });
  const sleep = async (option: string) => {
    await page.locator(".player-panel button", { hasText: /Sleep|chapter|:\d\d$/ }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: option, exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  await sleep("End of chapter");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(playing).toBeVisible();
  // On to the next chapter: the timer means that one now.
  await page.getByRole("button", { name: "Next chapter" }).click();
  await expect(chapter).toHaveText("Part 2");
  await expect.poll(async () => seconds(await clock.textContent()), { timeout: 20_000 }).toBeGreaterThan(2);
  await expect(playing).toBeVisible();
  await playing.click();

  // Five minutes set, and more than that spent paused. The clock is behind
  // while it is set and then put right: a clock ahead would leave the server a
  // place dated in the future, which outlives what the other tests do.
  await page.evaluate(() => {
    const now = Date.now;
    Date.now = () => now.call(Date) - 6 * 60_000;
    (window as unknown as { rightClock: () => void }).rightClock = () => (Date.now = now);
  });
  await sleep("5 min");
  await page.evaluate(() => (window as unknown as { rightClock: () => void }).rightClock());
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(2500);
  await expect(playing).toBeVisible();
  await playing.click();
});

test.describe("with answers made up here", () => {
  // In Safari's engine the service worker asks the server itself, out of the test's reach.
  test.use({ serviceWorkers: "block" });

  test("an audiobook opened before this browser knows its place starts there all the same", async ({ page }) => {
    await signIn(page);
    const { works } = (await (
      await page.request.get("api/works", {
        headers: {
          authorization: `Bearer ${
            ((await (await page.request.post("api/auth/login", { data: { username: userFor(test.info().project.name), password: "correct-horse", device_name: "place" } })).json()) as { token: string }).token
          }`,
        },
      })
    ).json()) as { works: { title: string; editions: { id: string }[] }[] };
    const id = works.find((work) => work.title === "Night Crossing")!.editions[0]!.id;
    // Its place, from another device, arrives as over a slow connection.
    await page.route(/\/api\/sync\/pull/, async (route) => {
      const answer = await route.fetch();
      const body = (await answer.json()) as { progress: object[] };
      await new Promise((resolve) => setTimeout(resolve, 700));
      const locator = { type: "audio", position_ms: 95_000, track: 0, track_position_ms: 95_000 };
      body.progress = [{ edition_id: id, locator, percent: 95 / 180, finished: false, updated_at: Date.now(), device_id: "elsewhere" }];
      await route.fulfill({ response: answer, json: body });
    });
    await page.evaluate((edition) => (location.hash = `#/listen/${edition}`), id);
    await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
    // Read once, as it opens: not from the start first and there later.
    expect(await page.locator(".times .whole").textContent()).toMatch(/^5[23]%/);
  });
});
