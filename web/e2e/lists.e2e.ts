import { expect } from "@playwright/test";
import { openSheet, signIn, test } from "./helpers";

test("a book can be put on a reading list and rated, and the server keeps both", async ({ page }) => {
  await signIn(page);
  await openSheet(page, "A Long Walk");
  const sheet = page.getByRole("dialog", { name: "A Long Walk" });
  const saved = page.waitForResponse((answer) => answer.url().includes("/sync/push") && answer.ok());
  await sheet.getByLabel("Reading list").selectOption({ label: "Want to read" });
  await sheet.getByRole("button", { name: "4 stars" }).click();
  await expect(sheet.getByRole("button", { name: "4 stars" })).toHaveAttribute("aria-pressed", "true");
  await saved;
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);

  const list = page.getByRole("combobox", { name: "Reading list" });
  await list.selectOption({ label: "Want to read" });
  await expect(page.locator(".work")).toHaveCount(1);
  await expect(page.locator(".work")).toContainText("A Long Walk");
  await list.selectOption({ label: "Any list" });

  // Forget what this browser holds, as another device would start: the server has it.
  await page.waitForTimeout(2500);
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) if (key.startsWith("books.sync.")) localStorage.removeItem(key);
  });
  await page.reload();
  await openSheet(page, "A Long Walk");
  await expect(sheet.getByLabel("Reading list")).toHaveValue("want");
  await expect(sheet.getByRole("button", { name: "4 stars" })).toHaveAttribute("aria-pressed", "true");

  // Leave the book as it was found.
  await sheet.getByLabel("Reading list").selectOption({ label: "Not on a list" });
  await sheet.getByRole("button", { name: "4 stars" }).click();
  await expect(sheet.getByRole("button", { name: "4 stars" })).toHaveAttribute("aria-pressed", "false");
  await page.waitForTimeout(2500);
});
