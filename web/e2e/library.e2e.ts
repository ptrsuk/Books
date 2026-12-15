import { expect } from "@playwright/test";
import { openSheet, signIn, test, userFor } from "./helpers";

test("signs in and lists the library", async ({ page }) => {
  await signIn(page);
  for (const title of ["The River Book", "Field Notes", "Night Crossing", "A Long Walk"]) {
    await expect(page.locator(".work", { hasText: title })).toBeVisible();
  }
});

test("a wrong password is refused", async ({ page }, info) => {
  await page.goto("/");
  await page.getByLabel("User name").fill(userFor(info.project.name));
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Library" })).toHaveCount(0);
});

test("collections can be made, filled and deleted", async ({ page }, info) => {
  await signIn(page);
  const name = `Rivers ${info.project.name}`;
  await page.getByRole("button", { name: "New collection" }).click();
  await page.getByLabel("Name of the new collection").fill(name);
  await page.getByLabel("Name of the new collection").press("Enter");
  const chip = page.getByRole("group", { name: "Collections" }).getByRole("button", { name });
  // A new collection opens straight away, and is empty.
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Everything" }).click();

  await openSheet(page, "The River Book");
  await page.getByRole("group", { name: "Collections this title is in" }).getByRole("button", { name }).click();
  await page.getByRole("button", { name: "Close" }).click();

  await chip.click();
  await expect(page.locator(".work")).toHaveCount(1);
  await expect(page.locator(".work", { hasText: "The River Book" })).toBeVisible();

  await page.getByRole("button", { name: "Delete collection" }).click();
  await expect(chip).toHaveCount(0);
  await expect(page.locator(".work")).toHaveCount(4);
});
