import { expect, type Page } from "@playwright/test";
import { openTitle, showBars, signIn, test, userFor } from "./helpers";

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await openTitle(page, "Field Notes", "Read");
  await expect(page.locator(".pdf-page canvas:visible").first()).toBeVisible({ timeout: 30_000 });
});

test("shows the pages and jumps to one", async ({ page }) => {
  await expect(page.locator(".page-jump")).toContainText("of 14");
  const jump = page.getByLabel("Go to page");
  await jump.fill("5");
  await jump.press("Enter");
  await expect(page.locator('.pdf-page[data-page="5"] canvas')).toBeVisible();
  await expect(page.locator('.pdf-page[data-page="5"] .textLayer')).toContainText("Section 5");
});

test("finds words in the PDF and outlines them on their page", async ({ page }) => {
  await page.getByRole("button", { name: "Search in this book" }).click();
  await page.getByRole("searchbox").fill("section 9");
  const hits = page.locator(".search-panel .mark");
  await expect(hits).toHaveCount(1);
  await expect(hits.first()).toContainText("Page 9");
  await hits.first().click();
  await expect(page.locator('.pdf-page[data-page="9"] .pdf-found')).toBeVisible();
  await expect(page.locator('.pdf-page[data-page="9"] .pdf-found')).toBeInViewport();
});

// A one-pixel see-through PNG stands in for the picture an iPad sends with a drawing.
const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

test("handwriting made on another device appears on its page, and goes when erased", async ({ page, request }) => {
  const other = await (
    await request.post("api/auth/login", {
      data: { username: userFor(test.info().project.name), password: "correct-horse", device_name: "tablet", platform: "ios" },
    })
  ).json();
  const headers = { authorization: `Bearer ${other.token}` };
  const works = (await (await request.get("api/works", { headers })).json()).works as {
    title: string;
    editions: { id: string }[];
  }[];
  const edition = works.find((work) => work.title === "Field Notes")!.editions[0]!.id;
  const push = (row: object) =>
    request.post("api/sync/push", {
      headers,
      data: { progress: [], ink: [{ edition_id: edition, page: 0, updated_at: Date.now(), ...row }] },
    });

  expect((await push({ format: "pencilkit", data: "AAAA", preview: DOT, deleted: false })).ok()).toBe(true);
  // The book opens where an earlier test left it; the picture is only fetched for a page near the screen.
  const jump = page.getByLabel("Go to page");
  await jump.fill("1");
  await jump.press("Enter");
  const ink = page.locator('.pdf-page[data-page="1"] .pdf-ink');
  await expect(ink).toBeInViewport();
  await expect.poll(() => ink.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);

  expect((await push({ deleted: true })).ok()).toBe(true);
  await expect(ink).toHaveCount(0);
});

const pagesInRow = (page: Page, number: number) =>
  page
    .locator(`.pdf-row:has(.pdf-page[data-page="${number}"]) .pdf-page`)
    .evaluateAll((pages) => pages.map((each) => (each as HTMLElement).dataset.page));

async function goToPage(page: Page, number: number) {
  await showBars(page);
  const jump = page.getByLabel("Go to page");
  await jump.fill(String(number));
  await jump.press("Enter");
  await expect(page.locator(`.pdf-page[data-page="${number}"]`)).toBeInViewport();
}

async function display(page: Page, group: string, choice: string) {
  await showBars(page);
  await page.getByRole("button", { name: "Display settings" }).click();
  await page.getByRole("region", { name: group }).getByRole("button", { name: choice, exact: true }).click();
  await page.keyboard.press("Escape");
}

/** The part of a page that is on show, without the edges that are trimmed off. */
const shown = (page: Page, number: number) => page.locator(".pdf-trim", { has: page.locator(`[data-page="${number}"]`) });

test("a wide screen shows two pages side by side, a narrow one shows one", async ({ page }) => {
  const size = page.viewportSize()!;
  const wide = size.width >= 1000;
  if (wide) {
    // The first page stands alone, like a cover, so that facing pages stay facing.
    await goToPage(page, 1);
    expect(await pagesInRow(page, 1)).toEqual(["1"]);
    await goToPage(page, 2);
    expect(await pagesInRow(page, 2)).toEqual(["2", "3"]);
    const left = (await shown(page, 2).boundingBox())!;
    const right = (await shown(page, 3).boundingBox())!;
    expect(right.x).toBeGreaterThan(left.x + left.width);
    expect(right.x + right.width).toBeLessThanOrEqual(size.width);

    // Asking for the right-hand page of a pair names that page, not its neighbour.
    const jump = page.getByLabel("Go to page");
    await jump.fill("3");
    await jump.press("Enter");
    await expect(jump).toHaveValue("3");
    await expect(page.locator('.pdf-page[data-page="3"]')).toBeInViewport();
  } else {
    await goToPage(page, 2);
    expect(await pagesInRow(page, 2)).toEqual(["2"]);
  }

  await display(page, "Pages side by side", wide ? "One" : "Two");
  await expect.poll(() => pagesInRow(page, 2)).toEqual(wide ? ["2"] : ["2", "3"]);
  if (!wide) {
    const right = (await shown(page, 3).boundingBox())!;
    expect(right.x + right.width).toBeLessThanOrEqual(size.width + 1);
  }
  await display(page, "Pages side by side", "Auto");
  await expect.poll(() => pagesInRow(page, 2)).toEqual(wide ? ["2", "3"] : ["2"]);
});

test("fit page shows a whole page at once, fit width fills the screen", async ({ page }) => {
  const size = page.viewportSize()!;
  await display(page, "Pages side by side", "One");
  await display(page, "Zoom", "Fit page");
  const jump = page.getByLabel("Go to page");
  await jump.fill("4");
  await jump.press("Enter");
  const sheet = shown(page, 4);
  await expect(sheet.locator("canvas")).toBeVisible();
  await expect
    .poll(async () => {
      const box = (await sheet.boundingBox())!;
      return box.height <= size.height && box.width <= size.width && box.y >= 0 && box.y + box.height <= size.height + 1;
    })
    .toBe(true);

  await display(page, "Zoom", "Fit width");
  await expect.poll(async () => (await sheet.boundingBox())!.width).toBeGreaterThan(size.width * 0.9);
  // The tall page no longer fits: an upright page as wide as the screen is taller than it.
  if (size.width > size.height) expect((await sheet.boundingBox())!.height).toBeGreaterThan(size.height);
  await display(page, "Pages side by side", "Auto");
});

test("the contents drawer shows every page as a small picture to jump to", async ({ page }) => {
  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  const strip = page.getByRole("list", { name: "Pages" });
  await expect(strip.getByRole("button")).toHaveCount(14);
  // Pictures are drawn as they come into view.
  const eleventh = strip.getByRole("button", { name: "Page 11", exact: true });
  await eleventh.scrollIntoViewIfNeeded();
  await expect
    .poll(() => eleventh.locator("canvas").evaluate((canvas: HTMLCanvasElement) => canvas.width))
    .not.toBe(300);
  await eleventh.click();
  await expect(page.getByRole("dialog", { name: "Pages" })).toHaveCount(0);
  await expect(page.locator('.pdf-page[data-page="11"]')).toBeInViewport();
  await expect(page.getByLabel("Go to page")).toHaveValue("11");

  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  await expect(page.getByRole("button", { name: "Page 11", exact: true })).toHaveAttribute("aria-current", "true");
});

test("pages turn one at a time, by key, button and tap, and keep their place", async ({ page }) => {
  await display(page, "Pages side by side", "One");
  await goToPage(page, 3);
  const shown = () =>
    page.locator(".pdf-page").evaluateAll((all) => all.filter((each) => getComputedStyle(each).visibility !== "hidden").map((each) => (each as HTMLElement).dataset.page));
  expect(await shown()).toEqual(["3"]);
  await page.keyboard.press("ArrowRight");
  await expect.poll(shown).toEqual(["4"]);
  await showBars(page);
  await page.getByRole("button", { name: "Next page" }).click();
  await expect.poll(shown).toEqual(["5"]);
  // A tap at the left edge goes back.
  const size = page.viewportSize()!;
  await page.mouse.click(size.width * 0.08, size.height / 2);
  await expect.poll(shown).toEqual(["4"]);
  await expect(page.locator(".reader-foot")).toContainText("Page 4 of 14");

  // The long scroll is still there for those who want it.
  await display(page, "Reading", "Scroll");
  await expect.poll(async () => (await shown()).length).toBe(14);
  await expect(page.locator('.pdf-page[data-page="4"]')).toBeInViewport();
  await display(page, "Reading", "Pages");
  await expect.poll(shown).toEqual(["4"]);

  // Scrolled to the very end, it is the last page that is being read.
  await display(page, "Reading", "Scroll");
  await page.locator(".pdf-scroll").evaluate((box) => box.scrollTo(0, box.scrollHeight));
  await expect(page.locator(".reader-foot")).toContainText("Page 14 of 14");
  await display(page, "Reading", "Pages");
  await expect.poll(shown).toEqual(["14"]);
  await display(page, "Pages side by side", "Auto");
});

test.describe("with an audiobook", () => {
  // WebKit hides the requests of a page a service worker controls from the test's routes.
  test.use({ serviceWorkers: "block" });

  test("the voice marks its sentence, turns the pages, and Listen and Read keep the page", async ({ page, request }) => {
    const login = await (
      await request.post("api/auth/login", {
        data: { username: userFor(test.info().project.name), password: "correct-horse", device_name: "pdf voice" },
      })
    ).json();
    const headers = { authorization: `Bearer ${login.token}` };
    const works = (await (await request.get("api/works", { headers })).json()).works as { title: string; editions: { id: string }[] }[];
    const of = (title: string) => works.find((work) => work.title === title)!.editions[0]!.id;
    const [book, audio] = [of("Field Notes"), of("Night Crossing")];
    // Two sentences a page, six seconds a page, from page 3 on.
    const pages = Array.from({ length: 14 }, (_, index) => ({
      href: `page=${index + 1}`,
      chars: 200,
      lines: [
        [0, 0.1, 0.1, 0.8, 0.02],
        [100, 0.1, 0.2, 0.8, 0.02],
      ],
    }));
    const points = [2, 3, 4, 5].flatMap((index, n) => [
      [index, 0, n * 6000],
      [index, 100, n * 6000 + 3000],
    ]);
    await page.route(/\/api\/editions\/[^/]+\/alignments$/, (route) =>
      route.fulfill({ json: [{ ebook_edition_id: book, audio_edition_id: audio, format: "books-align-1" }] }),
    );
    await page.route(/\/api\/alignments\/[^/]+\/[^/]+$/, (route) =>
      route.fulfill({ json: { format: "books-align-1", map: { version: 1, resources: pages, points } } }),
    );
    await page.reload();
    const jump = page.getByLabel("Go to page");
    await expect(jump).toBeVisible({ timeout: 30_000 });
    await jump.fill("3");
    await jump.press("Enter");
    await showBars(page);
    // Everything in the bar is inside it, also on a phone.
    const tooWide = () => page.locator(".reader-bar.top").evaluate((bar) => bar.scrollWidth - bar.clientWidth);
    expect(await tooWide()).toBeLessThanOrEqual(0);
    const screen = page.viewportSize()!;
    if (screen.width < 500) {
      for (const width of [393, 360]) {
        await page.setViewportSize({ ...screen, width });
        await expect.poll(tooWide, `${width} wide`).toBeLessThanOrEqual(0);
        await page.screenshot({ path: test.info().outputPath(`bar-${width}.png`), clip: { x: 0, y: 0, width, height: 90 } });
      }
      await page.setViewportSize(screen);
      await showBars(page);
    }
    await page.getByRole("button", { name: "Read aloud from this page" }).click();
    await expect(page.locator('.pdf-page[data-page="3"] .pdf-wash[data-kind="voice"]')).toBeInViewport({ timeout: 15_000 });
    // The voice goes on to the next page, and the book with it.
    await expect(page.locator('.pdf-page[data-page="4"] .pdf-wash[data-kind="voice"]')).toBeInViewport({ timeout: 15_000 });
    await page.getByRole("button", { name: "Stop reading aloud" }).click();
    await expect(page.locator(".pdf-wash")).toHaveCount(0);

    await showBars(page);
    const at = await jump.inputValue();
    await page.getByRole("button", { name: "Listen from here" }).click();
    await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Pause" }).click();
    await page.getByRole("button", { name: "Read from here" }).click();
    await expect(jump).toHaveValue(at, { timeout: 30_000 });
  });
});
