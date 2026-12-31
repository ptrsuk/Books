import { expect, type Page } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { bookReady, openTitle, showBars, signIn, test } from "./helpers";

// Books that never say where their chapters are. The files are made here and
// handed to the page in place of The River Book and Field Notes.

test.use({ serviceWorkers: "block" });

const words = (count: number, seed: number) =>
  Array.from({ length: count }, (_, index) => ["river", "mill", "heron", "lock", "reeds", "otter", "weir"][(index * 3 + seed) % 7]).join(" ");
const paragraph = (seed: number) => `The ${words(45 + (seed % 5) * 9, seed)}.`;

/** Seven chapters in one file, named by nothing but bold, centred lines; no contents. */
function plainBook(): Buffer {
  const body = Array.from({ length: 7 }, (_, chapter) => {
    const lines = Array.from({ length: 14 }, (_, at) => `<p>${paragraph(chapter * 17 + at)}</p>${at % 4 === 3 ? `<p class="c"><b>A Section ${chapter + 1}${at}</b></p>` : ""}`);
    return `<p class="c"><b>Chapter ${chapter + 1}</b></p>${lines.join("\n")}<p>${paragraph(chapter)}</p>`;
  }).join("\n");
  return Buffer.from(
    zipSync({
      mimetype: strToU8("application/epub+zip"),
      "META-INF/container.xml": strToU8(
        `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      ),
      "book.opf": strToU8(
        `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Plain</dc:title><dc:language>en</dc:language></metadata><manifest><item id="a" href="all.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`,
      ),
      "all.xhtml": strToU8(
        `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title><style>.c{text-align:center}</style></head><body>${body}</body></html>`,
      ),
    }),
  );
}

/** Every heading that is on the screen, with how much room and which text follows it there. */
const headingsShown = async (page: Page) => {
  for (const frame of page.frames()) {
    const found = await frame
      .evaluate(() => {
        const holder = window.frameElement as HTMLElement | null;
        if (!holder || holder.style.visibility === "hidden") return null;
        // Where its words are: the element itself also has the unseen room that keeps it on its page.
        const first = (element: Element) => {
          const words = document.createRange();
          words.selectNodeContents(element);
          return [...words.getClientRects()].find((box) => box.width > 0 && box.height > 0);
        };
        const onScreen = (element: Element) => {
          const box = first(element);
          return Boolean(box && box.left >= -1 && box.left < innerWidth - 1);
        };
        return [...document.querySelectorAll("[data-heading]")].filter(onScreen).map((each) => ({
          text: each.textContent!,
          top: first(each)!.top,
          followed: onScreen(each.nextElementSibling!),
          column: Math.floor(first(each)!.left / (innerWidth / 2)),
          next: Math.floor(first(each.nextElementSibling!)!.left / (innerWidth / 2)),
        }));
      })
      .catch(() => null);
    if (found) return found;
  }
  return [];
};

test("a book in one file with no contents gets chapters, each on a page of its own", async ({ page }) => {
  await page.route(/\/api\/editions\/[^/]+\/file/, (route) => route.fulfill({ body: plainBook(), contentType: "application/epub+zip" }));
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  const list = page.getByRole("dialog").getByRole("listitem");
  await expect(list.filter({ hasText: /^Chapter \d+$/ })).toHaveCount(7);
  await page.getByRole("dialog").getByRole("button", { name: "Chapter 4", exact: true }).click();
  await expect(page.locator(".page-line")).toHaveText("Chapter 4");
  // It is at the top of its page (or column), not wherever the chapter before ran out.
  await expect.poll(async () => (await headingsShown(page)).find((each) => each.text === "Chapter 4")?.top ?? 999).toBeLessThan(150);

  // What is left is counted to where the next chapter begins, not to the end of the file.
  const foot = page.getByText(/^(\d+ pages? left in chapter|Last page of the chapter)$/);
  await expect(foot).toBeVisible();
  const total = Number(/of (\d+)/.exec(await page.getByText(/^Page \d+ of \d+$/).first().innerText())![1]);
  expect(Number(/^\d+/.exec(await foot.innerText())?.[0] ?? 0)).toBeLessThan(total / 4);

  // On through the next chapters: no heading is left at the foot of a page without its text.
  const seen = new Set<string>();
  for (let turn = 0; turn < 24 && seen.size < 4; turn += 1) {
    await page.waitForTimeout(250);
    for (const each of await headingsShown(page)) {
      seen.add(each.text);
      expect(each.next, `"${each.text}" has its text beneath it`).toBe(each.column);
    }
    await page.keyboard.press("ArrowRight");
  }
  expect(seen.size).toBeGreaterThan(3);
});

test("a PDF with no contents gets them from its headings, not from the header on every page", async ({ page, browser, browserName, isMobile }) => {
  test.skip(browserName !== "chromium" || isMobile, "only desktop Chromium can print the PDF this needs");
  const maker = await (await browser.newContext()).newPage();
  const sheets = Array.from(
    { length: 9 },
    (_, index) =>
      `<section><header>THE HISTORY OF RIVERS</header>${index % 3 === 0 ? `<div class="big">Chapter ${index / 3 + 1}</div><div class="mid">Of Mills ${index}</div>` : ""}<p>${paragraph(index)}</p><p>${paragraph(index + 3)}</p><footer>${index + 1}</footer></section>`,
  );
  await maker.setContent(
    `<style>@page{size:400px 600px;margin:0}html,body{margin:0}section{height:598px;position:relative;padding:70px 40px;box-sizing:border-box;break-after:page;font:12px serif}section:last-child{break-after:auto}header{position:absolute;top:20px;left:0;right:0;text-align:center;font:bold 17px serif}footer{position:absolute;bottom:20px;left:0;right:0;text-align:center}.big{font-size:24px}.mid{font-size:19px}</style>${sheets.join("")}`,
  );
  const file = await maker.pdf({ preferCSSPageSize: true, outline: false });
  await maker.context().close();
  // Its text, with no word of where the chapters are.
  await page.route(/\/api\/editions\/[^/]+\/file/, (route) => route.fulfill({ body: file, contentType: "application/pdf" }));
  await page.route(/\/api\/editions\/[^/]+$/, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...((await answer.json()) as object), chapters: [] } });
  });
  await signIn(page);
  await openTitle(page, "Field Notes", "Read");
  await expect(page.locator(".pdf-page canvas:visible").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".page-jump")).toContainText("of 9");
  await showBars(page);
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("button", { name: "Contents", exact: true }).last().click();
  const entries = page.getByRole("dialog").getByRole("listitem");
  // Each with the page it is on after it: 1, 4 and 7.
  await expect(entries).toHaveText(["Chapter 1: Of Mills 01", "Chapter 2: Of Mills 34", "Chapter 3: Of Mills 67"]);
  await entries.nth(1).getByRole("button").click();
  await expect(page.getByLabel("Go to page")).toHaveValue("4");
});
