import { expect, type Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { bookReady, expectInBook, goToChapter, openTitle, quietVoice, showBars, signIn, test, userFor } from "./helpers";

// Going between a book and its audiobook. The test library has no real pair,
// so the page is told that The River Book has been lined up with Night
// Crossing: chapters 3 and 4, a sentence every 0.4 seconds.

// WebKit hides the requests of a page a service worker controls from the test's routes.
test.use({ serviceWorkers: "block" });

const STEP = 400;
/** The text of a chapter as the alignment tool counts it, worked out apart from the app's own code. */
const textOf = (source: string) =>
  source
    .replace(/^[\s\S]*<body>/, "")
    .replace(/<\/body>[\s\S]*$/, "")
    .replace(/<\/?(p|h1)>/g, "\n")
    .replace(/\s+/g, " ")
    .trim();

async function editions(page: Page) {
  const login = await page.request.post("api/auth/login", {
    data: { username: userFor(test.info().project.name), password: "correct-horse", device_name: "switching" },
  });
  const headers = { authorization: `Bearer ${((await login.json()) as { token: string }).token}` };
  const { works } = (await (await page.request.get("api/works", { headers })).json()) as {
    works: { title: string; editions: { id: string; kind: string }[] }[];
  };
  const find = (title: string) => works.find((work) => work.title === title)!.editions[0]!.id;
  return { headers, book: find("The River Book"), audio: find("Night Crossing") };
}

async function linedUp(page: Page) {
  const { headers, book, audio } = await editions(page);
  const files = unzipSync(new Uint8Array(await (await page.request.get(`api/editions/${book}/file`, { headers })).body()));
  const resources = [3, 4].map((number) => {
    const href = Object.keys(files).find((name) => name.endsWith(`c${number}.xhtml`))!;
    return { href, text: textOf(strFromU8(files[href]!)) };
  });
  const points: number[][] = [];
  resources.forEach(({ text }, resource) => {
    for (const start of [0, ...[...text.matchAll(/\. (?=[AT])/g)].map((match) => match.index + 2)]) points.push([resource, start, points.length * STEP]);
  });
  // Half a second a word, from the start of each sentence.
  const words = points.map(([resource, start], index) => {
    const next = points[index + 1];
    const sentence = resources[resource!]!.text.slice(start, next && next[0] === resource ? next[1] : undefined);
    return [...sentence.matchAll(/\S+/g)].slice(1).flatMap((word, at, all) => [word.index - (at ? all[at - 1]!.index : 0), 500]);
  });
  const map = { version: 1, resources: resources.map(({ href, text }) => ({ href, chars: text.length })), points, words };
  await page.route(/\/api\/editions\/[^/]+\/alignments$/, (route) =>
    route.fulfill({
      json: route.request().url().includes(book) || route.request().url().includes(audio)
        ? [{ ebook_edition_id: book, audio_edition_id: audio, format: "books-align-1" }]
        : [],
    }),
  );
  await page.route(/\/api\/alignments\/[^/]+\/[^/]+$/, (route) => route.fulfill({ json: { format: "books-align-1", map } }));
  return { resources, points };
}

const pageLabel = async (page: Page) => (await page.locator(".reader-foot span").last().textContent())!;

async function turnOn(page: Page) {
  const before = await pageLabel(page);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(700);
  return { before, after: await pageLabel(page) };
}

/** The words washed as being read out, and whether they start on the screen. */
const voice = (page: Page, kind = "voice") =>
  Promise.all(
    page.frames().map((frame) =>
      frame
        .evaluate((kind) => {
          const element = window.frameElement as HTMLElement | null;
          if (!element || element.style.visibility === "hidden") return null;
          const mark = (CSS as unknown as { highlights?: Map<string, Set<Range>> }).highlights?.get(`earmark-${kind}`);
          const range = mark && [...mark][0];
          if (!range) return null;
          const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
          return { text: range.toString().replace(/\s+/g, " "), seen: boxes.some((box) => box.left >= -1 && box.left < innerWidth) };
        }, kind)
        .catch(() => null),
    ),
  ).then((all) => all.find(Boolean) ?? null);

test("Listen goes to the words on the page, and Read comes back to the same page", async ({ page }) => {
  const { points, resources } = await linedUp(page);
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 3/);
  const clock = page.locator(".times span").first();
  const seconds = async () => (await clock.textContent())!.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  for (const turns of [0, 3]) {
    for (let turn = 0; turn < turns; turn += 1) await turnOn(page);
    // Not still the book's first page, which it opened on.
    await expect.poll(() => pageLabel(page)).toMatch(/^Page (?!1 )\d+ of \d+$/);
    const before = await pageLabel(page);
    await showBars(page);
    await page.getByRole("button", { name: "Listen from here" }).click();
    await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
    // A second try finds the page listened to already, and goes on from there.
    if (turns === 0 && test.info().retry === 0) await expect(clock).toHaveText(/^0:0[0-3]$/);
    else await expect.poll(seconds).toBeGreaterThan(5);
    await page.getByRole("button", { name: "Pause" }).click();
    await page.getByRole("button", { name: "Read from here" }).click();
    await bookReady(page);
    await expect.poll(() => pageLabel(page)).toBe(before);
  }

  // Back to listening with no page turned: on from the last words heard, not from the top of the page.
  await showBars(page);
  await page.getByRole("button", { name: "Listen from here" }).click();
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  const top = await seconds();
  await expect.poll(seconds).toBeGreaterThan(top + 3);
  await page.getByRole("button", { name: "Pause" }).click();
  const left = await seconds();
  await page.getByRole("button", { name: "Read from here" }).click();
  await bookReady(page);
  await showBars(page);
  // At once: the page may still be on its way to its place in the chapter.
  await page.getByRole("button", { name: "Listen from here" }).click();
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  await expect.poll(seconds).toBeGreaterThanOrEqual(left);
  expect(await seconds()).toBeLessThan(left + 3);
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByRole("button", { name: "Read from here" }).click();
  await bookReady(page);
  expect(points.length).toBeGreaterThan(resources.length * 150);

  // Switching does not pile up steps to go back through: the library is one step away.
  await showBars(page);
  await page.getByRole("button", { name: "Back to the library" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
});

test("read aloud marks each sentence, turns the page with the voice, and lets go when the reader turns away", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium lets a test start sound and read what is marked");
  const { points, resources } = await linedUp(page);
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 3/);
  await expect.poll(() => pageLabel(page)).toMatch(/^Page/);
  await showBars(page);
  await page.getByRole("button", { name: "Read aloud from this page" }).click();
  await expect(page.getByRole("region", { name: "Audiobook" })).toBeVisible();
  const sentences = new Set(
    points.map(([resource, from], index) => {
      const next = points[index + 1];
      return resources[resource!]!.text.slice(from, next?.[0] === resource ? next![1] : undefined).trim();
    }),
  );
  // Over a stretch long enough for several page turns, what is marked is a whole sentence and on the screen.
  const heard = new Set<string>();
  const pages = new Set<string>();
  let seen = 0;
  let looks = 0;
  const said = new Set<string>();
  // How much fits on a page depends on the machine's fonts: go on, within reason, until one has been turned.
  while (looks < 40 || (pages.size < 2 && looks < 110)) {
    looks += 1;
    await page.waitForTimeout(400);
    const now = await voice(page);
    if (now) {
      heard.add(now.text.trim());
      expect(sentences.has(now.text.trim()), now.text).toBe(true);
      if (now.seen) seen += 1;
    }
    const word = await voice(page, "word");
    if (word) said.add(word.text);
    pages.add((await pageLabel(page)) + (await page.locator(".reader-progress p").first().textContent()));
  }
  expect(heard.size).toBeGreaterThan(5);
  // One word at a time, without what stands around it.
  expect(said.size).toBeGreaterThan(2);
  for (const word of said) expect(word).toMatch(/^[\p{L}\p{N}][^\s.,]*$/u);
  expect(pages.size, "the pages turned").toBeGreaterThan(1);
  expect(seen / looks, "share of the time the voice was on the page shown").toBeGreaterThan(0.8);

  // Turning well away leaves the voice behind; the pages stay put until asked back.
  for (let turn = 0; turn < 4; turn += 1) await turnOn(page);
  const back = page.getByRole("button", { name: "Back to the voice" });
  await expect(back).toBeVisible();
  const away = await pageLabel(page);
  await page.waitForTimeout(1500);
  expect(await pageLabel(page)).toBe(away);
  await back.click();
  await expect(back).toHaveCount(0);
  await expect.poll(async () => (await voice(page))?.seen).toBe(true);
  await page.getByRole("button", { name: "Stop reading aloud" }).click();
  await expect(page.getByRole("region", { name: "Audiobook" })).toHaveCount(0);
  await expect.poll(() => voice(page)).toBe(null);
  await expect.poll(() => voice(page, "word")).toBe(null);
});

test("What did I miss? opens the book where the last minute began, with it marked, and goes back to listening", async ({ page, browserName }) => {
  await linedUp(page);
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 3/);
  // How long is left goes by the length of the text and how fast it is read.
  await showBars(page);
  await expect(page.locator(".time-left")).toContainText(/left in book/);
  await expect(page.locator(".time-left")).toContainText(/left in chapter/);
  for (let turn = 0; turn < 3; turn += 1) await turnOn(page);
  await showBars(page);
  await page.getByRole("button", { name: "Listen from here" }).click();
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  const clock = page.locator(".times span").first();
  const seconds = async () => (await clock.textContent())!.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  await expect.poll(seconds).toBeGreaterThan(5);
  await page.getByRole("button", { name: "Pause" }).click();
  const left = await seconds();
  await page.getByRole("button", { name: "Missed it?" }).click();
  await page.getByRole("button", { name: "1 min", exact: true }).click();
  await bookReady(page);
  const bar = page.getByRole("region", { name: "What you missed" });
  await expect(bar).toBeVisible();
  const marked = () =>
    Promise.all(
      page.frames().map((frame) =>
        frame
          .evaluate(() => {
            const mark = (CSS as unknown as { highlights?: Map<string, Set<Range>> }).highlights?.get("earmark-missed");
            return mark ? [...mark][0]!.toString().replace(/\s+/g, " ").trim() : "";
          })
          .catch(() => ""),
      ),
    ).then((all) => all.join(" ").trim()); // The last minute can begin in the chapter before.
  // Older Firefox cannot mark text without changing the page.
  if (browserName !== "firefox") await expect.poll(marked).toMatch(/^Chapter 3|^3|^The Long|^\S/);
  if (browserName !== "firefox") expect((await marked()).length).toBeGreaterThan(300);
  await bar.getByRole("button", { name: "Keep listening" }).click();
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  await expect.poll(seconds).toBeGreaterThanOrEqual(left - 1);
  expect(await seconds()).toBeLessThan(left + 12);
});

async function asOneTitle(page: Page, book: string, audio: string, headers: Record<string, string>, extra: object = {}) {
  // As if both files were in one folder: one title with two editions.
  const other = (await (await page.request.get(`api/editions/${audio}`, { headers })).json()) as { id: string };
  await page.route(/\/api\/works$/, async (route) => {
    const answer = await route.fetch();
    const body = (await answer.json()) as { works: { editions: { id: string }[] }[] };
    body.works = body.works.filter((work) => !work.editions.some((each) => each.id === audio));
    for (const work of body.works) if (work.editions.some((each) => each.id === book)) work.editions = [...work.editions.map((each) => ({ ...each, ...extra })), { ...other }];
    await route.fulfill({ response: answer, json: body });
  });
}

test("a book and audiobook nobody has lined up still switch, and say the place is a guess", async ({ page }) => {
  const { book, audio, headers } = await editions(page);
  await asOneTitle(page, book, audio, headers);
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 4/);
  await showBars(page);
  await page.getByRole("button", { name: "Listen from here" }).click();
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".toast", { hasText: "About here" })).toBeVisible();
  // Half way through the book is about half way through three minutes.
  await expect(page.locator(".chapter-name")).not.toBeEmpty();
  await expect(page.locator(".times .whole")).toContainText(/^(4[5-9]|5\d)%/);
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByRole("button", { name: "Read from here" }).click();
  await bookReady(page);
  await expect.poll(async () => Number(/Page (\d+)/.exec(await pageLabel(page))?.[1]) / Number(/of (\d+)/.exec(await pageLabel(page))?.[1])).toBeGreaterThan(0.42);
});

test("a different version of the book says so, and each keeps its own place", async ({ page }) => {
  await quietVoice(page);
  const { book, audio, headers } = await editions(page);
  await asOneTitle(page, book, audio, headers, { differs_from: [audio] });
  await page.route(new RegExp(`/api/editions/${book}$`), async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...((await answer.json()) as object), differs_from: [audio] } });
  });
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 4/);
  await expect.poll(() => pageLabel(page)).toMatch(/^Page \d+ of \d+$/);
  const before = await pageLabel(page);
  await showBars(page);
  await expect(page.getByRole("button", { name: "Listen from here" })).toBeVisible();
  // The audiobook says other words than the book, so it is the device that reads this one out.
  await page.getByRole("button", { name: "Read aloud from this page" }).click();
  await expect(page.getByRole("region", { name: "Reading aloud" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Audiobook" })).toHaveCount(0);
  await page.getByRole("button", { name: "Stop reading aloud" }).click();
  await expect.poll(() => pageLabel(page)).toBe(before);
  await showBars(page);
  const pulled = await (await page.request.get("api/sync/pull?since=0", { headers })).json();
  const row = (pulled.progress as { edition_id: string; percent: number }[]).find((each) => each.edition_id === audio);
  await page.getByRole("button", { name: "Listen from here" }).click();
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".toast", { hasText: "A different version" })).toBeVisible();
  // Where listening was left, not half way through like the book.
  const through = async () => parseInt((await page.locator(".times .whole").textContent())!, 10);
  await expect.poll(async () => Math.abs((await through()) - (row?.percent ?? 0) * 100)).toBeLessThan(5);
  await expect(page.getByRole("button", { name: "Missed it?" })).toHaveCount(0);
  await page.getByRole("button", { name: "Read from here" }).click();
  await bookReady(page);
  await expect.poll(() => pageLabel(page)).toBe(before);
});

test("a bookmark folds the corner of its own page only, survives a change of text size, and can be named", async ({ page }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 5/);
  const corner = page.locator(".corner");
  // Leave nothing from an earlier run.
  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("button", { name: "Bookmarks", exact: true }).click();
  const remove = page.getByRole("dialog").getByRole("button", { name: "Remove bookmark" });
  while ((await remove.count()) > 0) {
    const left = await remove.count();
    await remove.first().click();
    await expect(remove).toHaveCount(left - 1);
  }
  await page.keyboard.press("Escape");
  await turnOn(page);
  await expect(corner).toHaveAttribute("data-folded", "false");
  const box = (await corner.boundingBox())!;
  await page.mouse.click(box.x + box.width - 12, box.y + 12);
  await expect(corner).toHaveAttribute("data-folded", "true");
  // The pages either side are not bookmarked with it.
  await turnOn(page);
  await expect(corner).toHaveAttribute("data-folded", "false");
  await page.keyboard.press("ArrowLeft");
  await expect(corner).toHaveAttribute("data-folded", "true");

  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("button", { name: "Bookmarks", exact: true }).click();
  const list = page.getByRole("dialog");
  await expect(list.locator(".mark small")).toContainText(/Page \d+ · .*Chapter 5/);
  await list.getByRole("button", { name: "Name this bookmark" }).click();
  await list.getByRole("textbox", { name: "Bookmark name" }).fill("The good bit");
  await list.getByRole("button", { name: "Save" }).click();
  await expect(list.locator(".mark b")).toHaveText("The good bit");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Display settings" }).click();
  for (let press = 0; press < 3; press += 1) await page.getByRole("button", { name: /^(Larger|Increase)/ }).first().click();
  await page.keyboard.press("Escape");
  await goToChapter(page, /Chapter 1/);
  await expectInBook(page, /Chapter 1/);
  await expect(corner).toHaveAttribute("data-folded", "false");
  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("button", { name: "Bookmarks", exact: true }).click();
  await list.locator(".mark").click();
  await expect(corner).toHaveAttribute("data-folded", "true");
  await page.keyboard.press("b");
  await expect(corner).toHaveAttribute("data-folded", "false");
});
