import { expect, test, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ADMIN, baseUrl, Device, editions, koreader } from "../lib/api";
import { BOOK_AUTHOR, BOOK_TITLE, chapterHref, koreaderDigest, marker, md5, PARAGRAPHS } from "../lib/library";

// One story, in order, with three kinds of client on one account:
// the web reader in a real browser, "a phone" speaking the sync API, and
// "an e-reader" speaking KOReader's protocol. Each test checks that what
// one of them did is what the others see.

test.describe.configure({ mode: "serial" });

let page: Page;
let phone: Device;
let books: Awaited<ReturnType<typeof editions>>;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
  page = await context.newPage();
  page.on("pageerror", (error) => {
    throw error;
  });
});

test.afterAll(async () => {
  await page.context().close();
});

/** The line under the page: the chapter being read. */
const chapterShown = () => page.locator(".page-line").first();

async function openFromLibrary(title: string, button: RegExp) {
  await page.locator("button.work", { hasText: title }).click();
  await page.getByRole("dialog", { name: title }).getByRole("button", { name: button }).click();
}

async function backToLibrary() {
  await page.goto(`${baseUrl()}/#/library`);
  await expect(page.locator("button.work", { hasText: BOOK_TITLE })).toBeVisible();
}

test("first run: the browser creates the administrator and shows the library", async () => {
  await page.goto(`${baseUrl()}/#/library`);
  await page.getByLabel("User name").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Create account" }).click();

  // The button is named by what it shows: title, author, then the kind for screen readers.
  await expect(page.getByRole("button", { name: new RegExp(`^${BOOK_TITLE}\\s*${BOOK_AUTHOR}\\s*Book$`) })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Six Pages/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^The Test Audiobook/ })).toBeVisible();

  // The account the browser made is a normal one: the phone signs in to it.
  phone = await Device.signIn("Phone");
  books = await editions(phone);
  expect(Object.keys(books).sort()).toEqual(["audio", "epub", "pdf"]);
  const devices = await phone.get("/api/devices");
  expect(devices.length).toBe(2);
});

test("pages turned in the browser reach the phone", async () => {
  await openFromLibrary(BOOK_TITLE, /^(Read|Continue)$/);
  await expect(chapterShown()).toHaveText("Chapter 1");
  expect(await phone.progressOf(books.epub.id)).toBeUndefined();

  for (let turn = 0; turn < 4; turn++) {
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(350);
  }
  await expect
    .poll(async () => (await phone.progressOf(books.epub.id))?.percent ?? 0, { timeout: 20_000 })
    .toBeGreaterThan(0);
  const row = await phone.progressOf(books.epub.id);
  expect(row.locator.href).toBe(chapterHref(1));
  expect(row.locator.locations.progression).toBeGreaterThan(0);
  expect(row.percent).toBeLessThan(0.2);
});

test("a place reached on the phone is offered in the open book", async () => {
  const pushed = await phone.push({
    progress: [
      {
        edition_id: books.epub.id,
        locator: {
          href: chapterHref(4),
          type: "application/xhtml+xml",
          locations: { progression: 0.5, totalProgression: 0.7 },
        },
        percent: 0.7,
        updated_at: Date.now() + 1000,
      },
    ],
  });
  expect(pushed.progress[0].status).toBe("applied");

  const offer = page.locator(".toast", { hasText: "Jump to 70%?" });
  await expect(offer).toBeVisible();
  await offer.getByRole("button", { name: "Jump" }).click();
  await expect(chapterShown()).toHaveText("Chapter 4");

  // Reading on from there is sent back as the browser's own place.
  await page.waitForTimeout(600);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(async () => {
      const row = await phone.progressOf(books.epub.id);
      return row.locator.href === chapterHref(4) && row.locator.locations.progression > 0.5;
    })
    .toBe(true);
});

test("a highlight made on the phone shows in the browser, and deleting it there reaches the phone", async () => {
  const quote = marker(4, 40);
  const id = crypto.randomUUID();
  const now = Date.now();
  const pushed = await phone.push({
    annotations: [
      {
        id,
        edition_id: books.epub.id,
        kind: "highlight",
        color: "green",
        locator: {
          href: chapterHref(4),
          type: "application/xhtml+xml",
          title: "Chapter 4",
          locations: { progression: 40 / PARAGRAPHS, totalProgression: 0.73 },
          text: { highlight: quote, before: "", after: "" },
        },
        created_at: now,
        updated_at: now,
      },
    ],
  });
  expect(pushed.annotations[0].status).toBe("applied");

  // The bars around the page come and go with a tap in the middle of it.
  const bar = page.locator(".reader-bar.top");
  await expect(async () => {
    if ((await bar.getAttribute("data-visible")) !== "true") await page.mouse.click(550, 400);
    await expect(bar).toHaveAttribute("data-visible", "true", { timeout: 1500 });
  }).toPass();
  await bar.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("button", { name: "Highlights", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Highlights" });
  await expect(drawer.locator("q")).toHaveText(quote);

  await drawer.getByRole("button", { name: "Delete highlight" }).click();
  await expect(drawer.locator("q")).toHaveCount(0);
  await expect
    .poll(async () => {
      const pulled = await phone.pull();
      return pulled.annotations.find((each: any) => each.id === id)?.deleted;
    })
    .toBe(true);
  await page.keyboard.press("Escape");
});

test("an e-reader with KOReader shares the place with both", async () => {
  // The e-reader gets the book from the catalogue, so it holds the same file.
  const basic = Buffer.from(`${ADMIN.username}:${ADMIN.password}`).toString("base64");
  const download = await fetch(`${baseUrl()}/opds/download/${books.epub.id}/book.epub`, {
    headers: { authorization: `Basic ${basic}` },
  });
  expect(download.status).toBe(200);
  const file = new Uint8Array(await download.arrayBuffer());
  const folder = join(process.env.BOOKS_LIBRARY!, BOOK_AUTHOR, BOOK_TITLE);
  const onDisk = readFileSync(join(folder, readdirSync(folder).find((name) => name.endsWith(".epub"))!));
  expect(Buffer.from(file).equals(onDisk)).toBe(true);
  const document = koreaderDigest(file);

  const key = md5(ADMIN.password);
  expect((await koreader("GET", "/users/auth", key)).status).toBe(200);
  expect((await koreader("GET", "/users/auth", md5("not the password"))).status).toBe(401);

  // It has sent nothing yet, so it is told where the browser is.
  const before = await (await koreader("GET", `/syncs/progress/${document}`, key)).json();
  expect(before.device).toBe("Books");
  expect(before.progress).toMatch(/^\/body\/DocFragment\[4\]\/body\/p\[\d+\]\/text\(\)\.\d+$/);
  const paragraph = Number(/p\[(\d+)\]/.exec(before.progress)![1]);
  expect(paragraph).toBeGreaterThan(PARAGRAPHS / 2 - 2);
  expect(paragraph).toBeLessThan(PARAGRAPHS / 2 + 15);

  // Then it reads to the middle of chapter 2.
  const sent = await koreader("PUT", "/syncs/progress", key, {
    document,
    progress: "/body/DocFragment[2]/body/p[30]/text().0",
    percentage: 0.3,
    device: "Kobo Libra",
    device_id: "E2E0001",
  });
  expect(sent.status).toBe(200);

  // The phone sees it as a normal position…
  const row = await phone.progressOf(books.epub.id);
  expect(row.locator.href).toBe(chapterHref(2));
  expect(row.locator.locations.progression).toBeGreaterThan(0.45);
  expect(row.locator.locations.progression).toBeLessThan(0.52);
  // …and the open browser offers to follow.
  const offer = page.locator(".toast", { hasText: /Jump to \d+%\?/ });
  await expect(offer).toBeVisible();
  await offer.getByRole("button", { name: "Jump" }).click();
  await expect(chapterShown()).toHaveText("Chapter 2");

  // Its own record is what it gets back, until someone else moves.
  const after = await (await koreader("GET", `/syncs/progress/${document}`, key)).json();
  expect(after.device).toBe("Kobo Libra");
  expect(after.progress).toBe("/body/DocFragment[2]/body/p[30]/text().0");
});

test("a PDF opens at the page the phone left, and the browser's page goes back", async () => {
  await phone.push({
    progress: [
      {
        edition_id: books.pdf.id,
        locator: {
          href: "publication.pdf",
          type: "application/pdf",
          locations: { fragments: ["page=4"], position: 4, totalProgression: 0.5 },
        },
        percent: 0.5,
        updated_at: Date.now(),
      },
    ],
  });
  await backToLibrary();
  await openFromLibrary("Six Pages", /^(Read|Continue)$/);
  const pageBox = page.getByLabel("Go to page");
  await expect(pageBox).toHaveValue("4");

  await pageBox.fill("5");
  await pageBox.press("Enter");
  await expect
    .poll(async () => (await phone.progressOf(books.pdf.id)).locator.locations.position)
    .toBe(5);
});

test("an audiobook opens where the phone stopped listening", async () => {
  await phone.push({
    progress: [
      {
        edition_id: books.audio.id,
        locator: { type: "audio", position_ms: 45_000, track: 0, track_position_ms: 45_000 },
        percent: 0.5,
        updated_at: Date.now(),
      },
    ],
  });
  await backToLibrary();
  await openFromLibrary("The Test Audiobook", /^(Listen|Resume)$/);
  // Ninety seconds in three chapters: 0:45 is half way through the second.
  await expect(page.locator(".player-titles h1")).toHaveText("The Middle");
  await expect(page.getByLabel("Position in this chapter")).toHaveValue("15000");
  await expect(page.locator(".times .whole")).toContainText("50%");
});

test("the library shows what is in progress", async () => {
  await backToLibrary();
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Home" }).click();
  const shelf = page.getByRole("region", { name: "Continue" });
  // The one used last is the big one, the other two come first at the foot, and none is there twice.
  await expect(shelf.locator(".hero")).toContainText("The Test Audiobook");
  const others = await shelf.locator(".rail button").evaluateAll((all) => all.map((each) => each.getAttribute("aria-label") ?? ""));
  expect(others.slice(0, 2).sort()).toEqual([BOOK_TITLE, "Six Pages"].sort());
  expect(others).not.toContain("The Test Audiobook");
  expect(new Set(others).size).toBe(others.length);
});
