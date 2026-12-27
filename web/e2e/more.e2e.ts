import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { bookReady, openTitle, showBars, signIn, test } from "./helpers";

// Search inside every book, the library as a list, fonts of one's own, and
// the reading aids: the ruler, hands-free and speed reading.

const pageLabel = (page: Page) => page.locator(".reader-foot").first();

async function displaySettings(page: Page) {
  await showBars(page);
  await page.getByRole("button", { name: "Display settings", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Display settings" })).toBeVisible();
}

test("words are found inside the books, and lead to their page", async ({ page }) => {
  await signIn(page);
  await expect(page.locator(".work").first()).toBeVisible();
  // The server reads the books for this a little after it starts.
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const session = JSON.parse(localStorage.getItem("books.session") ?? "null")?.session;
          const answer = await fetch("/api/search/inside?q=crooked", { headers: { Authorization: `Bearer ${session?.token}` } });
          return answer.ok ? (await answer.json()).waiting : answer.status;
        }),
      { timeout: 60_000 },
    )
    .toBe(0);

  await page.getByPlaceholder("Search").fill("crooked post");
  const found = page.getByRole("region", { name: "The River Book" });
  await expect(found).toBeVisible();
  await expect(found.locator("mark").first()).toHaveText(/crooked/i);
  await expect(page.getByRole("button", { name: /^Inside books \(\d+\+?\)$/ })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /^Titles/ }).click();
  await expect(page.getByRole("heading", { name: "Nothing matches" })).toBeVisible();
  await page.getByRole("button", { name: /^Inside books/ }).click();
  await found.getByRole("listitem").first().getByRole("button").click();
  await bookReady(page);
  // The page with the words on it, and not only the paragraph's beginning.
  await expect
    .poll(async () => {
      for (const frame of await page.locator(".reader iframe:visible").all()) {
        const on = await frame.contentFrame().locator("body").evaluate((body) => {
          const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = node.textContent!.indexOf("crooked post");
            if (at < 0) continue;
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + 7);
            const { left, right } = range.getBoundingClientRect();
            return left >= 0 && right <= innerWidth;
          }
          return false;
        });
        if (on) return true;
      }
      return false;
    })
    .toBe(true);
});

test("the library can be a list, in the order of the series", async ({ page }) => {
  await signIn(page);
  await expect(page.locator(".work").first()).toBeVisible();
  const titles = await page.locator(".work").count();
  await page.getByRole("button", { name: "Show a list" }).click();
  await expect(page.locator(".book-line")).toHaveCount(titles);
  await page.getByLabel("Sort by").selectOption("progress");
  await page.reload();
  await expect(page.locator(".book-line")).toHaveCount(titles);
  await expect(page.getByLabel("Sort by")).toHaveValue("progress");
  await page.locator(".book-line", { hasText: "The River Book" }).click();
  await expect(page.getByRole("dialog", { name: "The River Book" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByLabel("Sort by").selectOption("title");
  await page.getByRole("button", { name: "Show covers" }).click();
  await expect(page.locator(".work").first()).toBeVisible();
});

test("a font of one's own is added, read in, and taken away", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await displaySettings(page);
  const name = `Lantern ${test.info().project.name.replace("-", " ")}`;
  await page.getByLabel("Font files").setInputFiles({
    name: `${name}.woff2`,
    mimeType: "font/woff2",
    buffer: await readFile("node_modules/@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2"),
  });
  const choice = page.getByRole("button", { name, exact: true });
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  const drawn = () =>
    page
      .locator(".reader iframe:visible")
      .first()
      .contentFrame()
      .locator("p")
      .first()
      .evaluate(async (p) => {
        const family = getComputedStyle(p).fontFamily;
        await p.ownerDocument.fonts.ready;
        return { family, loaded: [...p.ownerDocument.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replace(/"/g, "")) };
      });
  await expect.poll(async () => (await drawn()).family).toContain(name);
  await expect.poll(async () => (await drawn()).loaded.some((family) => family.includes(name))).toBe(true);

  // Still there the next time, and gone once removed.
  await page.reload();
  await bookReady(page);
  await expect.poll(async () => (await drawn()).loaded.some((family) => family.includes(name))).toBe(true);
  await displaySettings(page);
  await page.getByRole("button", { name: "Your fonts" }).click();
  await page.getByRole("button", { name: `Remove ${name}` }).click();
  await expect(choice).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await drawn()).family).not.toContain(name);
});

for (const [kind, title] of [
  ["an EPUB", "The River Book"],
  ["a PDF", "Field Notes"],
] as const) {
  test(`${kind} has a ruler, turns its own pages, and is read a word at a time`, async ({ page }) => {
    await signIn(page);
    await openTitle(page, title, "Read");
    if (kind === "a PDF") await expect(page.locator(".pdf-page canvas:visible").first()).toBeVisible({ timeout: 30_000 });
    else await bookReady(page);

    // The ruler: moved with the keys, over the page's foot to the next.
    await page.keyboard.press("r");
    const grip = page.getByRole("slider", { name: "Reading ruler" });
    await expect(grip).toBeVisible();
    const first = (await grip.boundingBox())!.y;
    await page.keyboard.press("ArrowDown");
    await expect.poll(async () => (await grip.boundingBox())!.y).toBeGreaterThan(first + 20);
    await grip.hover();
    await page.mouse.down();
    await page.mouse.move(200, first + 200, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await grip.boundingBox())!.y).toBeGreaterThan(first + 100);
    await page.keyboard.press("r");
    await expect(grip).toHaveCount(0);

    // Hands-free, at a pace no one reads at so that the test is short.
    const before = await pageLabel(page).innerText();
    await page.keyboard.press("h");
    const bar = page.getByRole("region", { name: "Hands-free reading" });
    await expect(bar).toBeVisible();
    await expect(bar.getByRole("status")).toContainText(/\d+ words\/min/);
    for (let press = 0; press < 25 && !(await bar.getByRole("button", { name: "Faster" }).isDisabled()); press += 1) await bar.getByRole("button", { name: "Faster" }).click();
    await expect(pageLabel(page)).not.toHaveText(before, { timeout: 45_000 });
    // It has stepped aside from the last lines, and a tap on the page brings it back.
    await expect(bar).toHaveCSS("opacity", "0", { timeout: 15_000 });
    const box = page.viewportSize()!;
    await page.mouse.click(box.width / 2, box.height / 2);
    await expect(bar).toHaveCSS("opacity", "1");
    await bar.getByRole("button", { name: "Pause" }).click();
    await expect(bar.getByRole("button", { name: "Go on" })).toBeVisible();
    await bar.getByRole("button", { name: "Stop hands-free reading" }).click();
    await expect(bar).toHaveCount(0);

    // Speed reading: words go by, wait when asked, and the page is found again.
    await page.keyboard.press("s");
    const speed = page.getByRole("dialog", { name: "Speed reading" });
    await expect(speed).toBeVisible();
    const word = speed.locator(".speed-line");
    await expect(word).toBeVisible();
    const one = await word.getAttribute("data-word");
    await expect(word).not.toHaveAttribute("data-word", one!, { timeout: 5_000 });
    await page.keyboard.press("Space");
    await expect(speed.locator(".speed-around")).not.toBeEmpty();
    const held = await word.getAttribute("data-word");
    await page.waitForTimeout(700);
    expect(await word.getAttribute("data-word")).toBe(held);
    await speed.getByRole("button", { name: "Next sentence" }).click();
    await speed.getByRole("button", { name: "Back to the page" }).click();
    await expect(speed).toHaveCount(0);
  });
}
