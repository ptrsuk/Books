import { expect } from "@playwright/test";
import { openSheet, signIn, test, userFor } from "./helpers";

test("signs in and lists the library", async ({ page }) => {
  await signIn(page);
  for (const title of ["The River Book", "Field Notes", "Night Crossing", "A Long Walk"]) {
    await expect(page.locator(".work", { hasText: title })).toBeVisible();
  }
});

test("a wrong password is refused", async ({ page }, info) => {
  await page.goto("/");
  await page.getByLabel("User name").fill(userFor(info.project.name));
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Library" })).toHaveCount(0);
});

test("collections can be made, filled and deleted", async ({ page }, info) => {
  await signIn(page);
  await expect(page.locator(".work").first()).toBeVisible();
  // Four made for the tests, and any a test has added since.
  const all = await page.locator(".work").count();
  const name = `Rivers ${info.project.name}`;
  await page.getByRole("button", { name: "New collection" }).click();
  await page.getByLabel("Name of the new collection").fill(name);
  await page.getByLabel("Name of the new collection").press("Enter");
  const chip = page.getByRole("group", { name: "Collections" }).getByRole("button", { name });
  // A new collection opens straight away, and is empty.
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Everything" }).click();

  await openSheet(page, "The River Book");
  await page.getByRole("group", { name: "Collections this title is in" }).getByRole("button", { name }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".sheet")).toHaveCount(0);

  await chip.click();
  await expect(page.locator(".work")).toHaveCount(1);
  await expect(page.locator(".work", { hasText: "The River Book" })).toBeVisible();

  await page.getByRole("button", { name: "Delete collection" }).click();
  await expect(chip).toHaveCount(0);
  await expect(page.locator(".work")).toHaveCount(all);
});

test.describe("with a made-up list", () => {
  // WebKit does not show Playwright the requests of a page its service worker
  // has taken over, so the list could not be swapped; the worker stays out.
  test.use({ serviceWorkers: "block" });

  test("a book with a dozen narrators keeps its page in shape, and the bar lines up with the books", async ({ page }) => {
    await page.route(/\/api\/works(\?|$)/, async (route) => {
      const answer = await route.fetch();
      const list = await answer.json();
      const work = list.works.find((entry: { title: string }) => entry.title === "The River Book");
      const narrators = Array.from({ length: 12 }, (_, i) => `Narrator Number ${i + 1}`);
      work?.editions.push({ ...work.editions[0], id: "cast", kind: "audio", duration_ms: 12_000_000, narrators });
      await route.fulfill({ response: answer, json: list });
    });
    await signIn(page);
    await expect(page.locator(".work").first()).toBeVisible();
    if (page.viewportSize()!.width >= 760) {
      await page.setViewportSize({ width: 2400, height: 1200 });
      const mark = (await page.getByRole("navigation", { name: "Main" }).getByRole("button").first().boundingBox())!;
      // The books may still be sliding in.
      await expect.poll(async () => Math.abs(mark.x - (await page.locator(".grid").boundingBox())!.x)).toBeLessThan(2);
    }
    await openSheet(page, "The River Book");
    const sheet = page.locator(".sheet");
    await expect(sheet).toContainText("Read by Narrator Number 1, Narrator Number 2 and 10 others");
    expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });

  test("a big library goes on the page a part at a time, and search still covers all of it", async ({ page }) => {
    // Two thousand titles, made from the real ones, stand in for a big library.
    await page.route("**/api/works", async (route) => {
      const answer = await route.fetch();
      const real = (await answer.json()) as { works: { id: string; title: string; sort_title: string; editions: { id: string; work_id: string }[] }[] };
      const works = Array.from({ length: 2000 }, (_, index) => {
        const from = real.works[index % real.works.length]!;
        const number = String(index).padStart(4, "0");
        return {
          ...from,
          id: `big-${number}`,
          title: `Volume ${number}`,
          sort_title: `volume ${number}`,
          editions: from.editions.map((edition, at) => ({ ...edition, id: `big-${number}-${at}`, work_id: `big-${number}` })),
        };
      });
      await route.fulfill({ json: { works, total: works.length, library_version: 1 } });
    });
    await signIn(page);
    const titles = page.locator(".work");
    await expect(titles.first()).toBeVisible();
    await expect(page.locator(".toolbar .count")).toHaveText("2000 titles");
    expect(await titles.count()).toBeLessThan(400);
    const before = await titles.count();
    await titles.last().scrollIntoViewIfNeeded();
    await expect.poll(() => titles.count()).toBeGreaterThan(before);
    // A title far past what is on the page is still found.
    await page.getByRole("searchbox", { name: "Search the library" }).fill("Volume 1987");
    await expect(titles).toHaveCount(1);
    await expect(titles.first()).toContainText("Volume 1987");
  });

  test("Home says so when the server cannot be reached, and stops saying so when it can", async ({ page, context }) => {
    await signIn(page);
    await expect(page.locator(".work").first()).toBeVisible();
    await expect(page.locator(".offline-note")).toHaveCount(0);
    await context.route("**/api/**", (route) => route.abort("internetdisconnected"));
    await page.reload();
    // The library as last seen is still there, with the note above it.
    await expect(page.locator(".work").first()).toBeVisible();
    await expect(page.locator(".offline-note")).toContainText("Offline");
    await context.unroute("**/api/**");
    await page.locator(".offline-note").getByRole("button", { name: "Try again" }).click();
    await expect(page.locator(".offline-note")).toHaveCount(0);
  });
});
