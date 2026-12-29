import { expect, type Frame, type Page } from "@playwright/test";
import { bookReady, expectInBook, openTitle, showBars, signIn, test } from "./helpers";

// Awkward books (made by edge-books.mjs): pages drawn as pictures, text that
// runs right to left or top to bottom, one chapter as long as a novel, and
// styles that would cut the text off.

/** The chapter frames on show: one, or two for facing pages. Readium keeps the neighbours loaded and hidden. */
async function shown(page: Page): Promise<Frame[]> {
  const frames: Frame[] = [];
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    const element = await frame.frameElement().catch(() => null);
    const hidden = await element?.evaluate((node) => (node as HTMLElement).style.visibility === "hidden").catch(() => true);
    if (element && !hidden) frames.push(frame);
  }
  return frames;
}

/** How far the chapter on show has been moved sideways from its start, in pixels. */
async function moved(page: Page): Promise<number> {
  const frame = (await shown(page))[0];
  return frame ? Math.abs(await frame.evaluate(() => document.scrollingElement!.scrollLeft).catch(() => 0)) : -1;
}

async function open(page: Page, title: string, chapter: string, words: string | RegExp) {
  await signIn(page);
  await openTitle(page, title, "Read");
  await bookReady(page);
  // The book opens where an earlier test left it.
  await page.keyboard.press("c");
  await page.getByRole("dialog").getByRole("button", { name: chapter, exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectInBook(page, words);
  await expect.poll(() => moved(page), `${title} opens at the start of ${chapter}`).toBe(0);
}

/** The chapter, at the head of the page. */
const head = (page: Page) => page.locator(".page-line").first();
const wide = (page: Page) => page.viewportSize()!.width >= 1000;

test("a fixed-layout book shows each page whole, two at a time on a wide screen", async ({ page }) => {
  await open(page, "River Plates", "Plate 1. Spring flood", "Spring flood");
  const view = page.viewportSize()!;
  // The whole plate is on screen, down to the words in its bottom corner.
  const whole = async (words: string) => {
    for (const frame of await shown(page)) {
      const box = await frame.getByText(words, { exact: true }).boundingBox({ timeout: 500 }).catch(() => null);
      if (box) return box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width + 1 && box.y + box.height <= view.height + 1;
    }
    return false;
  };
  await expect.poll(() => whole("Plate 1")).toBe(true);
  await expect.poll(() => whole("bottom corner 1")).toBe(true);

  await page.keyboard.press("ArrowRight");
  await expect.poll(() => whole("bottom corner 2")).toBe(true);
  // Facing pages on a wide screen; one page at a time on a phone.
  await expect.poll(() => whole("bottom corner 3")).toBe(wide(page));
  await expect(head(page)).toContainText("Plate 2");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => whole("bottom corner 1")).toBe(true);

  // Text settings would do nothing to a picture of a page, and there are no words to search.
  await page.keyboard.press("d");
  const settings = page.getByRole("dialog", { name: "Display settings" });
  await expect(settings).toContainText("cannot be restyled");
  await expect(settings.getByRole("region", { name: "Theme" })).toBeVisible();
  await expect(settings.getByRole("region", { name: "Font" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Search in this book" })).toHaveCount(0);
});

test("a right-to-left book turns leftwards: arrows, taps and the bar follow the page", async ({ page }) => {
  await open(page, "Kitab al-Nahr", "الفصل الأول", "الفصل الأول");
  const frame = (await shown(page))[0]!;
  expect(await frame.evaluate(() => getComputedStyle(document.documentElement).direction)).toBe("rtl");

  // The next page is to the left.
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => moved(page)).toBeGreaterThan(0);
  const once = await moved(page);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => moved(page)).toBe(0);
  // At the very start there is nowhere further back to go.
  await page.keyboard.press("ArrowRight");
  await expect(head(page)).toContainText("الفصل الأول");
  expect(await moved(page)).toBe(0);

  // A tap on the left edge goes on, one on the right edge goes back.
  const view = page.viewportSize()!;
  await page.mouse.click(view.width * 0.08, view.height / 2);
  await expect.poll(() => moved(page)).toBe(once);
  await page.mouse.click(view.width * 0.92, view.height / 2);
  await expect.poll(() => moved(page)).toBe(0);

  // The bar at the bottom runs the same way as the book.
  await showBars(page);
  const next = page.getByRole("button", { name: "Next page" });
  const previous = page.getByRole("button", { name: "Previous page" });
  expect((await next.boundingBox())!.x).toBeLessThan((await previous.boundingBox())!.x);
  await next.click();
  await expect.poll(() => moved(page)).toBe(once);

  // Space and Page Down always go on, whichever way the book runs.
  await page.keyboard.press("PageDown");
  await expect.poll(async () => (await moved(page)) > once || !(await head(page).innerText()).includes("الفصل الأول")).toBe(true);
});

test("a book in vertical lines moves a screen at a time through a chapter", async ({ page }) => {
  await open(page, "Kawa no Hon", "第一章", "第一章");
  const frame = (await shown(page))[0]!;
  expect(await frame.evaluate(() => getComputedStyle(document.documentElement).writingMode)).toBe("vertical-rl");
  const strip = await frame.evaluate(() => ({ length: document.scrollingElement!.scrollWidth, view: window.innerWidth }));
  // The chapter is longer than the screen: there is something to move through.
  expect(strip.length).toBeGreaterThan(strip.view * 1.5);

  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => moved(page)).toBeGreaterThan(strip.view * 0.5);
  const once = await moved(page);
  expect(once).toBeLessThan(strip.view);
  await expect(head(page)).toContainText("第一章");

  // On through the chapter to its end, and only then into the next one.
  let turns = 1;
  while ((await head(page).innerText()).includes("第一章")) {
    // Each turn moves more than half a screen, so the chapter ends within twice its length in screens.
    expect(turns, "the first chapter should end within twice its length in screens").toBeLessThan(Math.ceil((2 * strip.length) / strip.view) + 3);
    const before = await moved(page);
    await page.keyboard.press("PageDown");
    turns += 1;
    await expect
      .poll(
        // Further along this chapter, or the footer naming the next one. (The next chapter's
        // frame is on show at its start a moment before the footer says so: that is not a move on.)
        async () => (await moved(page)) > before || !(await head(page).innerText()).includes("第一章"),
        `turn ${turns} moves on from ${before} of ${strip.length - strip.view}`,
      )
      .toBe(true);
  }
  expect(turns).toBeGreaterThan(Math.floor(strip.length / strip.view));
  await expect(head(page)).toContainText("第二章");
  await expectInBook(page, "第二章");

  // Back lands at the end of the chapter before, not its beginning.
  await page.keyboard.press("ArrowRight");
  await expect(head(page)).toContainText("第一章");
  await expect.poll(() => moved(page)).toBeGreaterThan(once);

  // A mouse wheel turns downwards; here that carries the page sideways.
  // (There is no mouse wheel on a phone or tablet.)
  if (!test.info().project.use.hasTouch) {
    const before = await moved(page);
    const view = page.viewportSize()!;
    await page.mouse.move(view.width / 2, view.height / 2);
    await page.mouse.wheel(0, -240);
    await expect.poll(() => moved(page)).toBeLessThan(before - 100);
  }

  // Pages and columns mean nothing to one long strip; fonts and sizes still do.
  await page.keyboard.press("d");
  const settings = page.getByRole("dialog", { name: "Display settings" });
  await expect(settings.getByRole("region", { name: "Font" })).toBeVisible();
  await expect(settings.getByRole("region", { name: "Layout" })).toHaveCount(0);
});

test("a chapter as long as a novel opens, turns and can be searched to its last line", async ({ page }) => {
  test.slow();
  const started = Date.now();
  await open(page, "One Enormous Chapter", "Everything", "Paragraph 1:");
  expect(Date.now() - started, "opening the long chapter").toBeLessThan(25_000);

  for (let turn = 0; turn < 3; turn += 1) {
    const before = await moved(page);
    const pressed = Date.now();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => moved(page), { intervals: [50] }).toBeGreaterThan(before);
    expect(Date.now() - pressed, "turning a page").toBeLessThan(3_000);
  }
  await expect(head(page)).toContainText("Everything");

  await page.keyboard.press("/");
  await page.getByRole("searchbox").fill("very last line");
  const hits = page.locator(".search-panel .mark");
  await expect(hits).toHaveCount(1, { timeout: 30_000 });
  await hits.first().click();
  // Measured inside the chapter itself: asking from outside for a place in three megabytes
  // of text takes Safari longer than the helper used elsewhere allows.
  await expect
    .poll(
      async () => {
        const seen = await Promise.all(
          (await shown(page)).map((frame) =>
            frame.evaluate(() => {
              const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
              for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const at = (node as Text).data.indexOf("The very last line");
                if (at < 0) continue;
                const range = document.createRange();
                range.setStart(node, at);
                range.setEnd(node, at + 18);
                const box = range.getBoundingClientRect();
                return box.left >= 0 && box.left < window.innerWidth && box.top >= 0 && box.top < window.innerHeight;
              }
              return false;
            }),
          ),
        );
        return seen.includes(true);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  await page.keyboard.press("Escape");

  // The last page of the chapter really is the last: the next turn leaves it.
  await page.keyboard.press("ArrowRight");
  await expect(head(page)).toContainText("After");
  await expectInBook(page, "A short page after the long one.");
});

test("a book whose styles would cut its text off is shown in full all the same", async ({ page }) => {
  await open(page, "Careless Styles", "Part 1", "Careless paragraph 1 of part 1");
  const frame = (await shown(page))[0]!;
  const measured = await frame.evaluate(() => {
    const column = parseFloat(getComputedStyle(document.documentElement).columnWidth) || window.innerWidth;
    const width = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().width;
    const ink = getComputedStyle(document.querySelector("p")!).color.match(/\d+/g)!.map(Number);
    return {
      column,
      plate: width("p.plate"),
      table: width("table"),
      pre: width("pre"),
      // The book says its body is one screen tall and must not scroll.
      bodyOverflow: getComputedStyle(document.body).overflowY,
      end: document.querySelector("#end1")!.getClientRects().length,
      ink: ink[0]! + ink[1]! + ink[2]!,
    };
  });
  expect(measured.plate).toBeLessThanOrEqual(measured.column + 1);
  expect(measured.table).toBeLessThanOrEqual(measured.column + 1);
  expect(measured.pre).toBeLessThanOrEqual(measured.column + 1);
  expect(measured.bodyOverflow).toBe("visible");
  expect(measured.end).toBeGreaterThan(0);

  // Every paragraph can be reached by turning pages, down to the last words.
  const seen = new Set<number>();
  for (let turn = 0; turn < 60; turn += 1) {
    const visible = await frame.evaluate(() => {
      const numbers: number[] = [];
      document.querySelectorAll("p").forEach((paragraph, index) => {
        const box = paragraph.getClientRects()[0];
        if (box && box.left >= 0 && box.right <= window.innerWidth + 1 && box.top >= 0 && box.bottom <= window.innerHeight + 1) numbers.push(index);
      });
      return numbers;
    });
    visible.forEach((index) => seen.add(index));
    if (seen.has(40)) break;
    const before = await moved(page);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => moved(page)).toBeGreaterThan(before);
  }
  // Forty paragraphs and the closing line.
  expect([...seen].sort((a, b) => a - b)).toEqual(Array.from({ length: 41 }, (_, index) => index));
  await expectInBook(page, "The last words of part 1.");
  await expect(head(page)).toContainText("Part 1");

  // The book spells out black ink; on a dark page the words must still show.
  await page.keyboard.press("d");
  await page.getByRole("dialog", { name: "Display settings" }).getByRole("button", { name: "Slate", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect
    .poll(() =>
      frame.evaluate(() => {
        const ink = getComputedStyle(document.querySelector("p")!).color.match(/\d+/g)!.map(Number);
        return ink[0]! + ink[1]! + ink[2]!;
      }),
    )
    .toBeGreaterThan(450);
});

/** Turns pages until these words are on show, and says how many pages with nothing on them went by. */
async function turnTo(page: Page, words: string, most: number): Promise<number> {
  let empty = 0;
  for (let turn = 0; turn < most; turn += 1) {
    const seen = await (await shown(page))[0]!.evaluate((wanted) => {
      let text = "";
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent!.trim()) continue;
        range.selectNodeContents(node);
        const box = range.getClientRects()[0];
        if (box && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight) text += `${node.textContent} `;
      }
      return { found: text.includes(wanted), empty: !text.trim() };
    }, words);
    if (seen.found) return empty;
    if (seen.empty) empty += 1;
    const before = await moved(page);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => moved(page), `a page after ${before} on the way to ${words}`).toBeGreaterThan(before);
  }
  throw new Error(`${words} never came on show.`);
}

test("a table longer than the page goes on over the next ones", async ({ page }) => {
  test.slow();
  await open(page, "The Weir Ledger", "Boxed", "Boxed 1");
  await turnTo(page, "Boxed 90", 60);
  await page.keyboard.press("c");
  await page.getByRole("dialog").getByRole("button", { name: "Long", exact: true }).click();
  await expectInBook(page, "Long 1");
  await turnTo(page, "Long 90", 60);
});

test("empty lines at the end of a chapter do not make a page of their own", async ({ page }) => {
  await open(page, "The Weir Ledger", "Gaps", "Chapter 1");
  expect(await turnTo(page, "Chapter 4", 20)).toBe(0);
});

test("pictures listed as pages are shown as pages", async ({ page }) => {
  await open(page, "Bare Drawings", "Drawing 1", "Drawing 1");
  await expectInBook(page, "foot of 1");
  await page.keyboard.press("ArrowRight");
  await expectInBook(page, "foot of 2");
});

test("FictionBook and plain text files open like any other book", async ({ page }) => {
  await open(page, "The Lamplighter", "The last lamp", "The last lamp was lit in the dark.");
  await page.goto("/#/library");
  await openTitle(page, "The Ferry Log", "Read");
  await bookReady(page);
  await page.keyboard.press("c");
  await page.getByRole("dialog").getByRole("button", { name: /Evening/ }).click();
  await expectInBook(page, "The ferry crossed back in the evening");
});
