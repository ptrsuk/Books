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
  await sheet.getByRole("button", { name: "Add 1 file" }).click();
  // A second try of this test finds the file from the first.
  await expect(sheet.getByRole("list", { name: "Progress" })).toContainText(/Added|Already in the library/);
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".work", { hasText: title })).toBeVisible({ timeout: 45_000 });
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
  const title = `Uploaded Book ${info.project.name}`;
  const fixed = `Corrected Book ${info.project.name}`;
  await signInAsAdministrator(page);
  const either = page.locator(".work").filter({ hasText: new RegExp(`(Uploaded|Corrected) Book ${info.project.name}$|(Uploaded|Corrected) Book ${info.project.name}\\D`) });
  await expect(either.first()).toBeVisible({ timeout: 45_000 });
  await either.first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "Edit details" }).click();
  await sheet.getByLabel("Title").fill(fixed);
  await sheet.getByLabel("Authors, with commas between them").fill("Una Upload, Ed Itor");
  await sheet.getByLabel("Series", { exact: true }).fill("Test Shelf");
  await sheet.getByLabel("Number in the series").fill("2");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByRole("heading", { name: fixed })).toBeVisible();
  await expect(sheet).toContainText("Una Upload, Ed Itor");
  await expect(sheet).toContainText("Test Shelf · Book 2");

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

  // The split-off book starts with the details of the one it left, so it is given its own again.
  const splitOff = page.getByRole("button", { name: /^A Long Walk.*\bBook$/ });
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
