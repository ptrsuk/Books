import { expect, type Page } from "@playwright/test";
import { openSheet, signIn, test } from "./helpers";

// What goes wrong on a real phone on a home network and never in a test on a
// laptop: a plain-HTTP address, a server that does not answer, a full disk,
// a connection that drops in the middle.

async function signInAsAdministrator(page: Page) {
  await page.goto("/");
  await page.getByLabel("User name").fill("reader");
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

test.describe("with the browser's answers changed", () => {
  // See library.e2e.ts: WebKit hides a controlled page's requests from Playwright.
  test.use({ serviceWorkers: "block" });

  test("an address that never answers is given up on, with advice", async ({ page }) => {
    test.setTimeout(60_000);
    // A wrong address on a home network does not refuse: it says nothing.
    await page.route("http://nowhere.test:6500/**", () => new Promise(() => {}));
    await page.goto("/");
    await page.getByRole("button", { name: "Change" }).click();
    await page.getByLabel("Server address").fill("nowhere.test:6500");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("button", { name: "Connecting…" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText("Nothing answered at that address in time", { timeout: 20_000 });
    // And the form is usable again.
    await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  test("on a plain-HTTP address, downloading still works and the limits are explained", async ({ page }) => {
    // The test server is on localhost, which browsers treat as secure: make it look like a home network address.
    await page.addInitScript(() => Object.defineProperty(window, "isSecureContext", { get: () => false }));
    await signIn(page);
    await openSheet(page, "The River Book");
    const sheet = page.getByRole("dialog", { name: "The River Book" });
    const kept = sheet.getByRole("button", { name: /^Downloaded/ });
    if (await kept.count()) await kept.click();
    await sheet.getByRole("button", { name: /^Download to this device/ }).click();
    await expect(kept).toBeVisible();
    await expect(page.locator(".toast", { hasText: "Downloads need the server to be in reach here" })).toBeVisible();

    await page.goto("/#/settings");
    const downloads = page.getByRole("region", { name: "Downloads" });
    await expect(downloads).toContainText("1 title");
    await expect(downloads.getByRole("note").first()).toContainText("This address is plain HTTP");
    await expect(downloads.getByRole("note").first()).toContainText("HTTPS");
    // The way out is one tap away: the step-by-step guide.
    await downloads.getByRole("link", { name: "How to get an HTTPS address" }).click();
    await expect(page.getByRole("heading", { name: "Giving Earmark an HTTPS address" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "The easy way: Tailscale Serve" })).toBeVisible();
    await expect(page.locator(".help pre").first()).toHaveText("tailscale serve --bg 8080");
    // The guide is part of the app: nothing was fetched from anywhere else for it.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByRole("region", { name: "Downloads" })).toBeVisible();

    await downloads.getByRole("button", { name: "Remove all" }).click();
    await expect(downloads).toContainText("Nothing downloaded");
  });

  test("a download that will not fit says so before it starts", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "storage", {
        get: () => ({
          estimate: async () => ({ usage: 999_000, quota: 1_000_000 }),
          persist: async () => false,
          persisted: async () => false,
        }),
      });
    });
    await signIn(page);
    await openSheet(page, "Night Crossing");
    const sheet = page.getByRole("dialog", { name: "Night Crossing" });
    await sheet.getByRole("button", { name: /^Download to this device/ }).click();
    const toast = page.locator(".toast", { hasText: "The download did not finish" });
    await expect(toast).toContainText("the browser allows Earmark about");
    await expect(sheet.getByRole("button", { name: /^Download to this device/ })).toBeVisible();

    await page.goto("/#/settings");
    await expect(page.getByRole("region", { name: "Downloads" }).getByRole("note")).toContainText(/may clear downloads|clears downloads after a week/);
  });

  test("a download whose connection drops is tidied away and can be tried again", async ({ page }) => {
    await signIn(page);
    await openSheet(page, "Field Notes");
    const sheet = page.getByRole("dialog", { name: "Field Notes" });
    const kept = sheet.getByRole("button", { name: /^Downloaded/ });
    if (await kept.count()) await kept.click();
    let fail = true;
    await page.route("**/api/editions/*/file", (route) => (fail ? route.abort("connectionreset") : route.fallback()));
    await sheet.getByRole("button", { name: /^Download to this device/ }).click();
    // It tries again a few times by itself; the line comes back the second time round.
    await page.waitForTimeout(1500);
    fail = false;
    await expect(kept).toBeVisible({ timeout: 20_000 });
    await kept.click();
    await expect(sheet.getByRole("button", { name: /^Download to this device/ })).toBeVisible();
  });

  test("an upload cut off by the network can be sent again without choosing the file again", async ({ page }, info) => {
    await signInAsAdministrator(page);
    let fail = true;
    await page.route("**/api/library/upload*", (route) => (fail ? route.abort("connectionreset") : route.fulfill({ status: 409, json: { error: { code: "exists", message: "exists" } } })));
    await page.getByRole("button", { name: "Add books" }).click();
    const sheet = page.getByRole("dialog", { name: "Add books" });
    await sheet.getByLabel("Choose files").setInputFiles([{ name: `Cut Off ${info.project.name}.epub`, mimeType: "application/epub+zip", buffer: Buffer.from("x") }]);
    await sheet.getByRole("button", { name: "Add 1 file" }).click();
    await expect(sheet.getByRole("list", { name: "Progress" })).toContainText("The connection was lost");
    fail = false;
    await sheet.getByRole("button", { name: "Try the 1 not sent again" }).click();
    await expect(sheet.getByRole("list", { name: "Progress" })).toContainText("Already in the library");
    await expect(sheet.getByRole("button", { name: /not sent again/ })).toHaveCount(0);
    await sheet.getByRole("button", { name: "Done" }).click();
  });
});
