import { expect, test } from "@playwright/test";
import { bookReady, openSheet, openTitle, showBars, signIn } from "./helpers";

test("a downloaded book opens with the network off", async ({ page, context }) => {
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

  await context.setOffline(true);
  await sheet.getByRole("button", { name: /^(Read|Continue)$/ }).click();
  await bookReady(page);
  await expect(page.frameLocator(".reader iframe >> visible=true").first().locator("p").first()).toBeVisible();
  await context.setOffline(false);

  // Leave nothing behind for the next browser.
  await showBars(page);
  await page.getByRole("button", { name: "Back to the library" }).click();
  await openSheet(page, "The River Book");
  await sheet.getByRole("button", { name: "Downloaded. Remove from this device" }).click();
  await expect(sheet.getByRole("button", { name: /Download to this device/ })).toBeVisible();
});
