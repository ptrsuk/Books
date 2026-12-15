import { expect, type Page } from "@playwright/test";
import { signIn, test } from "./helpers";

async function signInAsAdministrator(page: Page) {
  await page.goto("/");
  await page.getByLabel("User name").fill("reader");
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

test("Settings gives the addresses for e-readers, ready to copy", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Settings" }).click();
  const card = page.getByRole("region", { name: "E-readers and other apps" });
  const base = new URL(page.url()).origin;
  await expect(card).toContainText(`${base}/opds`);
  await expect(card).toContainText(`${base}/kosync`);
  await card.getByRole("button", { name: "Copy the OPDS catalogue address" }).click();
  await expect(page.locator(".toast", { hasText: /Copied|could not be copied/ })).toBeVisible();
  // Someone who is not an administrator sees the library's state but not the controls, nor the people.
  await expect(page.getByRole("region", { name: "Library" })).toContainText(/Library scan|Scanning/);
  await expect(page.getByRole("button", { name: "Scan now" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "People" })).toHaveCount(0);
});

test("an administrator scans the library and adds and deletes a person", async ({ page }, info) => {
  const guest = `guest-${info.project.name}`;
  await signInAsAdministrator(page);
  await page.getByRole("button", { name: "Settings" }).click();

  const library = page.getByRole("region", { name: "Library" });
  await library.getByRole("button", { name: "Scan now" }).click();
  await expect(library).toContainText("Last finished", { timeout: 30_000 });
  await expect(library).toContainText("No problems");

  const people = page.getByRole("region", { name: "People" });
  await expect(people).toContainText("(you)");
  // Left from a run that stopped half way.
  if (await people.getByRole("button", { name: `Delete ${guest}`, exact: true }).count()) {
    await people.getByRole("button", { name: `Delete ${guest}`, exact: true }).click();
    await people.getByRole("button", { name: /their reading history/ }).click();
    await expect(people.getByText(guest, { exact: true })).toHaveCount(0);
  }
  await people.getByRole("button", { name: "Add a person" }).click();
  await people.getByLabel("User name").fill(guest);
  await people.getByLabel(/^Password/).fill("short");
  await people.getByRole("button", { name: "Make the account" }).click();
  await expect(people.getByRole("alert")).toContainText("8 characters");
  await people.getByLabel(/^Password/).fill("long-enough-word");
  await people.getByRole("button", { name: "Make the account" }).click();
  await expect(people.getByText(guest, { exact: true })).toBeVisible();

  // Deleting asks once more, since it takes their reading history with it.
  await people.getByRole("button", { name: `Delete ${guest}`, exact: true }).click();
  await people.getByRole("button", { name: "Keep" }).click();
  await expect(people.getByText(guest, { exact: true })).toBeVisible();
  await people.getByRole("button", { name: `Delete ${guest}`, exact: true }).click();
  await people.getByRole("button", { name: /their reading history/ }).click();
  await expect(people.getByText(guest, { exact: true })).toHaveCount(0);
});

test.describe("with the server's answer changed", () => {
  // See library.e2e.ts: WebKit hides a controlled page's requests from Playwright.
  test.use({ serviceWorkers: "block" });

  test("the addresses are left out where the server does not offer them", async ({ page }) => {
    await page.route("**/api/info", async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ json: { ...(await answer.json()), opds: false, kosync: false } });
    });
    await signIn(page);
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("region", { name: "Library" })).toBeVisible();
    await expect(page.getByRole("region", { name: "E-readers and other apps" })).toHaveCount(0);
  });
});
