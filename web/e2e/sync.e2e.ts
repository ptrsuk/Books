import { expect } from "@playwright/test";
import { bookReady, goToChapter, openTitle, signIn, test, userFor } from "./helpers";

// A phone whose date is set days ahead. The server refuses what it sends; the
// reader says so once, keeps the changes, and sends them when the date is right.

test("a device with the wrong date is told, and its place is saved once the date is right", async ({ page, request }) => {
  await page.addInitScript(() => {
    const real = Date.now.bind(Date);
    Date.now = () => real() + Number(localStorage.getItem("test.skew") ?? 0);
  });
  await signIn(page);
  await page.evaluate(() => localStorage.setItem("test.skew", String(3 * 86_400_000)));
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 6\./);

  const toast = page.locator(".toast", { hasText: "This device's date looks wrong" });
  await expect(toast).toBeVisible({ timeout: 15_000 });

  // What another device sees: the server did not take a place dated three days from now.
  const other = await (
    await request.post("api/auth/login", {
      data: { username: userFor(test.info().project.name), password: "correct-horse", device_name: "checker", platform: "ios" },
    })
  ).json();
  const held = async () => {
    const pulled = await (await request.get("api/sync/pull?since=0", { headers: { authorization: `Bearer ${other.token}` } })).json();
    const rows = (pulled.progress as { locator: { href?: string }; updated_at: number }[]).filter((row) => row.locator.href?.endsWith("c6.xhtml"));
    return rows.map((row) => row.updated_at);
  };
  expect((await held()).filter((time) => time > Date.now() + 86_400_000)).toEqual([]);
  const before = await held();

  // The date is put right (to within ten minutes: other tests in this run turn their own
  // clocks forward a little on the same account, and the later place must be this one).
  await page.evaluate(() => {
    localStorage.setItem("test.skew", String(10 * 60_000));
    window.dispatchEvent(new Event("online"));
  });
  await expect.poll(async () => (await held()).some((time) => !before.includes(time)), { timeout: 15_000 }).toBe(true);
  const [time] = await held();
  expect(time).toBeGreaterThan(Date.now() + 8 * 60_000);
  expect(time).toBeLessThan(Date.now() + 12 * 60_000);
});

// A server restored from a backup says so by giving its history a new name
// (docs/api.md, "After a restore"). The reader then offers everything it holds.

test.describe("with the server's answers changed", () => {
  // WebKit hides the requests of a page a service worker controls from the test's routes.
  test.use({ serviceWorkers: "block" });

  test("after the server is restored, the browser offers it everything it holds", async ({ page }) => {
    await signIn(page);
    await openTitle(page, "The River Book", "Read");
    await bookReady(page);
    await goToChapter(page, /Chapter 4\./);
    // The place has been sent, and nothing is left waiting.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const key = Object.keys(localStorage).find((name) => name.startsWith("books.sync"));
          const saved = JSON.parse((key && localStorage.getItem(key)) || "{}");
          return saved.history !== undefined && Object.keys(saved.queue ?? { x: 1 }).length === 0 && Object.keys(saved.progress ?? {}).length > 0;
        }),
      )
      .toBe(true);

    const offered: { progress: unknown[] }[] = [];
    await page.route("**/api/sync/push", async (route) => {
      offered.push(route.request().postDataJSON());
      await route.continue();
    });
    await page.route("**/api/sync/pull*", async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...(await answer.json()), history: "restored" } });
    });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => offered.reduce((count, body) => count + body.progress.length, 0), { timeout: 15_000 }).toBeGreaterThan(0);

    // Once is enough.
    const sent = offered.length;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(1500);
    expect(offered.length).toBe(sent);
  });
});
