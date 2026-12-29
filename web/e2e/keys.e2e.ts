import { expect } from "@playwright/test";
import { bookReady, openTitle, signIn, test } from "./helpers";

test("the keyboard works in the library and in a book", async ({ page }) => {
  await signIn(page);
  await page.keyboard.press("/");
  await expect(page.getByRole("searchbox")).toBeFocused();
  await page.getByRole("searchbox").blur();

  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toContainText("Search the library");
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);

  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await page.keyboard.press("?");
  await expect(help).toContainText("Next page");
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);

  await page.keyboard.press("c");
  await expect(page.getByRole("dialog").getByRole("button", { name: /Chapter 3\./ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.keyboard.press("b");
  await expect(page.getByRole("button", { name: "Remove bookmark" })).toBeAttached();
  await page.keyboard.press("b");
  await expect(page.getByRole("button", { name: "Bookmark this page" })).toBeAttached();

  await page.keyboard.press("/");
  await expect(page.getByRole("dialog").getByRole("searchbox")).toBeVisible();
  await page.keyboard.press("Escape");

  // With the cursor in the book itself, where the keys are pressed in the book's own frame.
  const view = page.viewportSize()!;
  await page.mouse.click(view.width / 2, view.height / 2);
  await page.keyboard.press("?");
  await expect(help).toContainText("Next page");
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
  await page.keyboard.press("d");
  await expect(page.getByRole("dialog").getByRole("button", { name: "Larger text" })).toBeVisible();
});

test("the app can be put on a home screen", async ({ page, request }) => {
  await page.goto("./#/library");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  const manifest = await (await request.get(new URL(href!, page.url()).href)).json();
  expect(manifest.display).toBe("standalone");
  for (const icon of manifest.icons) {
    const answer = await request.get(new URL(icon.src, new URL(href!, page.url())).href);
    expect(answer.ok(), icon.src).toBe(true);
    expect(answer.headers()["content-type"]).toContain(icon.type);
  }
  const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute("href");
  expect((await request.get(new URL(touch!, page.url()).href)).ok()).toBe(true);
});
