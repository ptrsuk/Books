import { check, keepsFocus } from "./axe";
import { expect, type Page } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { signIn, test } from "./helpers";

/** A one-chapter EPUB with a title of its own. */
function smallBook(title: string, id: string): Buffer {
  const files = {
    mimetype: [strToU8("application/epub+zip"), { level: 0 }] as [Uint8Array, { level: 0 }],
    "META-INF/container.xml": strToU8(
      `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    ),
    "content.opf": strToU8(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:${id}</dc:identifier>
<dc:title>${title}</dc:title><dc:creator>Una Upload</dc:creator><dc:language>en</dc:language>
<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="c1"/></spine></package>`),
    "nav.xhtml": strToU8(
      `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav></body></html>`,
    ),
    "c1.xhtml": strToU8(
      `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>One</h1><p>A book that arrived through the browser.</p></body></html>`,
    ),
  };
  return Buffer.from(zipSync(files));
}

async function signInAsAdministrator(page: Page) {
  await page.goto("/");
  await page.getByLabel("User name").fill("reader");
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

test("an administrator adds a book from this device and it joins the library", async ({ page }, info) => {
  const title = `Uploaded Book ${info.project.name}`;
  await signInAsAdministrator(page);
  await page.getByRole("button", { name: "Add books" }).click();
  const sheet = page.getByRole("dialog", { name: "Add books" });
  await sheet.getByLabel("Choose files").setInputFiles([
    { name: `${title}.epub`, mimeType: "application/epub+zip", buffer: smallBook(title, `00000000-0000-4000-8000-${info.project.name.length.toString().padStart(12, "0")}`) },
    { name: "holiday.txt", mimeType: "text/plain", buffer: Buffer.from("not a book") },
  ]);
  await expect(sheet.getByRole("list", { name: "Files to add" })).toContainText(`${title}/${title}.epub`);
  await expect(sheet).toContainText("Left out");
  await expect(sheet).toContainText("holiday.txt");
  await check(page, "add books");
  await keepsFocus(page, sheet, "the Add books panel");
  await sheet.getByRole("button", { name: "Add 1 file" }).click();
  // A second try of this test finds the file from the first.
  await expect(sheet.getByRole("list", { name: "Progress" })).toContainText(/Added|Already in the library/);
  await check(page, "add books, finished");
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".work", { hasText: title })).toBeVisible({ timeout: 45_000 });
});

test("a file dropped on the library is offered for adding", async ({ page }, info) => {
  test.skip(Boolean(info.project.use.hasTouch), "nothing is dragged onto a phone or tablet");
  await signInAsAdministrator(page);
  await expect(page.locator(".work").first()).toBeVisible();
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["not really a book"], "Dropped Story.epub", { type: "application/epub+zip" }));
    transfer.items.add(new File(["notes"], "readme.txt", { type: "text/plain" }));
    for (const type of ["dragenter", "dragover", "drop"]) {
      window.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
    }
  });
  const sheet = page.getByRole("dialog", { name: "Add books" });
  await expect(sheet.getByRole("list", { name: "Files to add" })).toContainText("Dropped Story/Dropped Story.epub");
  await expect(sheet).toContainText("readme.txt");
  // Nothing is sent until asked.
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
});

test("someone who is not an administrator is not offered it", async ({ page }) => {
  await signIn(page);
  await expect(page.locator(".work").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Add books" })).toHaveCount(0);
});

test.describe("with the server's answer changed", () => {
  // See library.e2e.ts: WebKit hides a controlled page's requests from Playwright.
  test.use({ serviceWorkers: "block" });

  test("a server with uploads turned off says how to turn them on", async ({ page }) => {
    await page.route("**/api/info", async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ json: { ...(await answer.json()), uploads: false } });
    });
    await signInAsAdministrator(page);
    await page.getByRole("button", { name: "Add books" }).click();
    const sheet = page.getByRole("dialog", { name: "Add books" });
    await expect(sheet).toContainText("does not accept uploads yet");
    await expect(sheet).toContainText("UPLOADS_ENABLED=true");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  });
});

test("an administrator corrects a book's details, joins it to another book and splits it off again", async ({ page }, info) => {
  // Works on the book this file's first test added, so the shared books stay as they are.
  const fixed = `Corrected Book ${info.project.name}`;
  await signInAsAdministrator(page);
  const either = page.locator(".work").filter({ hasText: new RegExp(`(Uploaded|Corrected) Book ${info.project.name}$|(Uploaded|Corrected) Book ${info.project.name}\\D`) });
  await expect(either.first()).toBeVisible({ timeout: 45_000 });
  await either.first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "Edit details" }).click();
  await expect(sheet.getByLabel("Title")).toBeVisible();
  await check(page, "edit details");
  await keepsFocus(page, sheet, "the book's sheet while editing");
  await sheet.getByLabel("Title").fill(fixed);
  await sheet.getByLabel("Authors, with commas between them").fill("Una Upload, Ed Itor");
  await sheet.getByLabel("Series", { exact: true }).fill("Test Shelf");
  await sheet.getByLabel("Number in the series").fill("2");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByRole("heading", { name: fixed })).toBeVisible();
  await expect(sheet).toContainText("Una Upload, Ed Itor");
  await expect(sheet).toContainText("Test Shelf · Book 2");

  // A picture of the administrator's choosing becomes the cover.
  await sheet.getByRole("button", { name: "Edit details" }).click();
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
  await sheet.getByLabel("Choose a picture").setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: pixel });
  await expect(page.locator(".toast", { hasText: "Cover changed" })).toBeVisible();
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(sheet.locator(".work-head .cover img")).toBeVisible();

  // Joined to the audiobook, the two are one book with two editions.
  await sheet.getByRole("button", { name: "Edit details" }).click();
  await sheet.getByPlaceholder("Find the other book").fill("A Long Walk");
  await sheet.getByRole("button", { name: "Join with A Long Walk" }).click();
  const joined = page.getByRole("dialog", { name: "A Long Walk" });
  await expect(joined.locator(".edition")).toHaveCount(2);
  await expect(page.locator(".work", { hasText: fixed })).toHaveCount(0);

  // Split off again, the book is back under its corrected title.
  await joined.getByRole("button", { name: "Edit details" }).click();
  await joined.getByRole("region", { name: "Editions" }).locator("li", { hasText: /^Book/ }).getByRole("button", { name: "Make it a separate book" }).click();
  await expect(joined.locator(".edition")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // The split-off book is named from its own file again, so the correction is made once more.
  const splitOff = page.locator(".work", { hasText: `Uploaded Book ${info.project.name}` });
  await expect(splitOff).toHaveCount(1);
  await splitOff.click();
  await sheet.getByRole("button", { name: "Edit details" }).click();
  await sheet.getByLabel("Title").fill(fixed);
  await sheet.getByLabel("Authors, with commas between them").fill("Una Upload");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByRole("heading", { name: fixed })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".work", { hasText: fixed })).toBeVisible();
  await expect(page.locator(".work", { hasText: "A Long Walk" })).toHaveCount(1);
});

test("books of a series are gathered, and the next one is offered once one is finished", async ({ page }, info) => {
  const second = `Corrected Book ${info.project.name}`;
  await signInAsAdministrator(page);
  const sheet = page.getByRole("dialog");
  // Two books are put in one series: the river book first, the added book after it.
  for (const [title, number] of [
    ["The River Book", "1"],
    [second, "2"],
  ] as const) {
    await page.locator(".work", { hasText: title }).first().click();
    await sheet.getByRole("button", { name: "Edit details" }).click();
    await sheet.getByLabel("Series", { exact: true }).fill("Waterways");
    await sheet.getByLabel("Number in the series").fill(number);
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(sheet).toContainText(`Waterways · Book ${number}`);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  }

  // Finishing the first brings the next one to Home.
  await page.locator(".work", { hasText: "The River Book" }).first().click();
  await sheet.getByLabel("Reading list").selectOption({ label: "Finished" });
  await page.keyboard.press("Escape");
  const next = page.getByRole("region", { name: "Next in series" });
  await expect(next.getByRole("button").first()).toContainText(/Corrected Book/);
  await expect(next.getByRole("button").first()).toContainText("Waterways · Book 2");

  // The Series view has a card for it; opening the card lists its books in order.
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "Series" }).click();
  const card = page.locator(".series-card", { hasText: "Waterways" });
  await expect(card).toContainText(/\d+ books/);
  await check(page, "series");
  // The card is a button like any other: the keyboard opens it.
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Waterways" })).toBeVisible();
  await check(page, "one series");
  await expect(page.locator(".work").first()).toContainText("The River Book");
  await expect(page.locator(".work").first()).toContainText("Book 1");
  await expect(page.locator(".work", { hasText: second })).toContainText("Book 2");
  await page.getByRole("button", { name: "All series" }).click();
  await expect(card).toBeVisible();

  // A book's sheet leads to its series too.
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "All", exact: true }).click();
  await page.locator(".work", { hasText: second }).first().click();
  await sheet.getByRole("button", { name: "Waterways" }).click();
  await expect(page.getByRole("heading", { name: "Waterways" })).toBeVisible();
});

test("an administrator removes a book from the library, after being told that nothing is deleted", async ({ page }, info) => {
  // A book of this test's own, so the others stay as they are.
  const title = `Unwanted Book ${info.project.name}`;
  await signInAsAdministrator(page);
  await page.getByRole("button", { name: "Add books" }).click();
  const adding = page.getByRole("dialog", { name: "Add books" });
  await adding.getByLabel("Choose files").setInputFiles([
    { name: `${title}.epub`, mimeType: "application/epub+zip", buffer: smallBook(title, `00000000-0000-4000-9000-${info.project.name.length.toString().padStart(12, "0")}`) },
  ]);
  await adding.getByRole("button", { name: "Add 1 file" }).click();
  await expect(adding.getByRole("list", { name: "Progress" })).toContainText(/Added|Already in the library/);
  await adding.getByRole("button", { name: "Done" }).click();
  const tile = page.locator(".work", { hasText: title });
  await expect(tile).toBeVisible({ timeout: 45_000 });

  await tile.click();
  const sheet = page.getByRole("dialog", { name: title });
  await sheet.getByRole("button", { name: "Edit details" }).click();
  const section = sheet.getByRole("region", { name: "Remove from library" });
  await expect(section).toContainText("moved to the server's removed folder, not deleted");

  // Asked once more, and "Keep it" changes nothing.
  await section.getByRole("button", { name: "Remove from library" }).click();
  await check(page, "remove from library, asking");
  await section.getByRole("button", { name: "Keep it" }).click();
  await expect(section.getByRole("button", { name: "Remove from library" })).toBeVisible();

  await section.getByRole("button", { name: "Remove from library" }).click();
  await section.getByRole("button", { name: "Yes, remove it" }).click();
  await expect(page.locator(".toast", { hasText: "Removed from the library" })).toContainText(".removed/");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(tile).toHaveCount(0);
});

test.describe("on a server that may not change its library", () => {
  test.use({ serviceWorkers: "block" });
  test("removing a book is not offered", async ({ page }) => {
    await page.route("**/api/info", async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ json: { ...(await answer.json()), uploads: false } });
    });
    await signInAsAdministrator(page);
    await page.locator(".work", { hasText: "A Long Walk" }).first().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: "Edit details" }).click();
    await expect(sheet.getByRole("region", { name: "Join with another book" })).toBeVisible();
    await expect(sheet.getByRole("region", { name: "Remove from library" })).toHaveCount(0);
  });
});
