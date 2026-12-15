import { expect } from "@playwright/test";
import { openTitle, signIn, test, userFor } from "./helpers";

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await openTitle(page, "Field Notes", "Read");
  await expect(page.locator(".pdf-page canvas").first()).toBeVisible({ timeout: 30_000 });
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
