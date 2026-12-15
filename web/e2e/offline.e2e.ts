import { expect } from "@playwright/test";
import { bookReady, openSheet, openTitle, showBars, signIn, test } from "./helpers";

// The server is made unreachable by refusing every request to it. Turning the
// whole network off in the test browser also blocks WebKit from showing pages
// it already holds in memory, which says nothing about a real device.
test("a downloaded book opens when the server cannot be reached", async ({ page, context }) => {
  await signIn(page);
  // Open it once so the reader's own code is loaded before the network goes.
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await showBars(page);
  await page.getByRole("button", { name: "Back to the library" }).click();

  await openSheet(page, "The River Book");
  const sheet = page.getByRole("dialog", { name: "The River Book" });
  await sheet.getByRole("button", { name: /Download to this device/ }).click();
  await expect(sheet.getByRole("button", { name: "Downloaded. Remove from this device" })).toBeVisible({ timeout: 30_000 });

  await context.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await sheet.getByRole("button", { name: /^(Read|Continue)$/ }).click();
  await bookReady(page);
  await expect(page.frameLocator(".reader iframe >> visible=true").first().locator("p").first()).toBeVisible();
  await context.unroute("**/api/**");

  // Leave nothing behind for the next browser.
  await showBars(page);
  await page.getByRole("button", { name: "Back to the library" }).click();
  await openSheet(page, "The River Book");
  await sheet.getByRole("button", { name: "Downloaded. Remove from this device" }).click();
  await expect(sheet.getByRole("button", { name: /Download to this device/ })).toBeVisible();
});
