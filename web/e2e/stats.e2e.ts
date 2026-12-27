import { expect } from "@playwright/test";
import { bookReady, openTitle, signIn, showBars, test } from "./helpers";

test("time spent reading is counted and shown in the reading stats", async ({ page }) => {
  // The clock is turned by hand, so two minutes of reading take a moment.
  await page.clock.install();
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  for (let turn = 0; turn < 9; turn += 1) {
    await page.keyboard.press("ArrowRight");
    await page.clock.runFor(15_000);
  }
  await showBars(page);
  await page.getByRole("button", { name: "Back to the library" }).click();
  await page.clock.runFor(2_000);
  // Leaving a book comes back to its sheet.
  await page.keyboard.press("Escape");
  await page.clock.runFor(1_000);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Reading stats" }).click();
  await page.clock.runFor(2_000);
  const totals = page.getByRole("region", { name: "Totals" });
  await expect(totals).toContainText(/Reading\s*[2-9] min/);
  // Two when the tests before this one read on the other side of midnight.
  await expect(totals).toContainText(/Days in a row\s*[12]$/);
  await expect(page.getByRole("button", { name: "The River Book" })).toBeVisible();
  await page.getByText("Show as a table").click();
  await expect(page.getByRole("table")).toContainText(/[2-9] min/);

  // A goal is kept on the server, and says how far along it is.
  const before = await page.getByLabel("Daily goal").inputValue();
  expect(before).toBe("");
  await page.getByLabel("Daily goal").selectOption("60");
  await expect(page.getByText(/of 60 minutes today/)).toBeVisible();
  await page.clock.runFor(2_000);
  await page.reload();
  await expect(page.getByLabel("Daily goal")).toHaveValue("60");
  await page.getByLabel("Daily goal").selectOption("");
  await expect(page.getByText("No goal", { exact: true }).first()).toBeAttached();
});
