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

  test("files the server could not use are listed with the reason, and lead to their book", async ({ page, request }) => {
    const admin = await (
      await request.post("api/auth/login", { data: { username: "reader", password: "correct-horse", device_name: "test", platform: "web" } })
    ).json();
    const works = (await (await request.get("api/works", { headers: { authorization: `Bearer ${admin.token}` } })).json()).works as {
      id: string;
      title: string;
      editions: { id: string }[];
    }[];
    const book = works.find((work) => work.title === "The River Book")!;
    await page.route("**/api/library/problems", (route) =>
      route.fulfill({
        json: {
          problems: [
            { edition_id: book.editions[0]!.id, work_id: book.id, title: book.title, kind: "epub", path: "River/river.epub", problem: "the file is damaged" },
          ],
        },
      }),
    );
    await signInAsAdministrator(page);
    await expect(page.locator(".work").first()).toBeVisible();
    await page.getByRole("button", { name: "Settings" }).click();
    const library = page.getByRole("region", { name: "Library" });
    await expect(library).toContainText("Cannot be used: the file is damaged");
    await expect(library).toContainText("River/river.epub");
    await expect(library).not.toContainText("No problems");
    await library.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "The River Book" })).toBeVisible();
  });

  test("a long list of devices shows five until asked for the rest", async ({ page }) => {
    await page.route("**/api/devices", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const answer = await route.fetch();
      const real = (await answer.json()) as { id: string; current: boolean }[];
      const mine = real.find((device) => device.current) ?? real[0]!;
      const more = Array.from({ length: 8 }, (_, index) => ({
        ...mine,
        id: `made-up-${index}`,
        name: `Old phone ${index + 1}`,
        current: false,
        last_seen_at: 1_700_000_000_000 - index,
      }));
      await route.fulfill({ json: [mine, ...more] });
    });
    await signIn(page);
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByText("And 4 more")).toBeVisible();
    await expect(page.getByText("Old phone 8")).toHaveCount(0);
    await page.getByRole("button", { name: "Show all" }).click();
    await expect(page.getByText("Old phone 8")).toBeVisible();
    await expect(page.getByText("9 devices")).toBeVisible();
    await page.getByRole("button", { name: "Show fewer" }).click();
    await expect(page.getByText("Old phone 8")).toHaveCount(0);
  });
});
