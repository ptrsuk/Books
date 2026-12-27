import { expect, type Page } from "@playwright/test";
import { check } from "./axe";
import { signInAsAdministrator, test } from "./helpers";

// Making a book and its audiobook one title. The other tests share this
// library, so what would change it is answered here; the server's own tests
// (server/tests/pairing.rs) cover what it does with it.

test.use({ serviceWorkers: "block" });

interface Work {
  id: string;
  title: string;
}

async function pretend(page: Page, pairs: [string, string][]) {
  const sent: { path: string; body: unknown }[] = [];
  let works: Work[] = [];
  await page.route(/\/api\/works(\?|$)/, async (route) => {
    const answer = await route.fetch();
    works = ((await answer.json()) as { works: Work[] }).works;
    await route.fulfill({ response: answer });
  });
  await page.route(/\/api\/pairs\/suggestions(\?.*)?$/, (route) => {
    const find = (title: string) => works.find((work) => work.title === title)!;
    return route.fulfill({
      json: {
        suggestions: pairs.map(([book, audiobook]) => ({
          ebook: find(book),
          audiobook: find(audiobook),
          confidence: 0.8,
          reason: "A similar title by the same author",
        })),
      },
    });
  });
  await page.route(/\/api\/(works\/[^/]+\/merge|pairs\/refuse)$/, (route) => {
    sent.push({ path: new URL(route.request().url()).pathname.replace(/^.*\/api/, ""), body: route.request().postDataJSON() });
    return route.request().url().endsWith("refuse") ? route.fulfill({ status: 204 }) : route.fulfill({ json: works[0] });
  });
  return { sent, id: (title: string) => works.find((work) => work.title === title)!.id };
}

test("the library asks whether a likely pair is one book, and takes yes, no and later", async ({ page }) => {
  const { sent, id } = await pretend(page, [
    ["The River Book", "Night Crossing"],
    ["The River Book", "A Long Walk"],
  ]);
  await signInAsAdministrator(page);
  const ask = page.getByRole("region", { name: "Link a book and its audiobook" });
  await expect(ask).toContainText("Are these the same book?");
  await expect(ask).toContainText("Night Crossing");
  await expect(ask).toContainText("1 more to look at");
  await check(page, "the question about a pair");
  await ask.getByRole("button", { name: "No" }).click();
  await expect(ask).toContainText("A Long Walk");
  expect(sent).toEqual([{ path: "/pairs/refuse", body: { ebook_work_id: id("The River Book"), audiobook_work_id: id("Night Crossing") } }]);
  await ask.getByRole("button", { name: "Yes, link them" }).click();
  await expect(page.locator(".toast", { hasText: "Linked" })).toBeVisible();
  await expect(ask).toHaveCount(0);
  expect(sent[1]).toEqual({ path: `/works/${id("The River Book")}/merge`, body: { work_ids: [id("A Long Walk")] } });

  await page.reload();
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Later" }).click();
  await expect(ask).toHaveCount(0);
});

test("a book's page offers its likely audiobook, and any other by name", async ({ page }) => {
  const { sent, id } = await pretend(page, [["The River Book", "Night Crossing"]]);
  await signInAsAdministrator(page);
  await page.locator(".grid .work", { hasText: "The River Book" }).first().click();
  const sheet = page.getByRole("dialog");
  const part = sheet.getByRole("region", { name: "Its audiobook" });
  await expect(part).toContainText("Is this its audiobook?");
  await expect(part.getByRole("button", { name: "Link Night Crossing" })).toBeVisible();
  await part.getByRole("button", { name: "Choose another" }).click();
  await part.getByPlaceholder("Find the audiobook").fill("long wa");
  await check(page, "choosing a book's audiobook");
  await part.getByRole("button", { name: "Link A Long Walk" }).click();
  await expect(page.locator(".toast", { hasText: "Linked" })).toBeVisible();
  expect(sent).toEqual([{ path: `/works/${id("The River Book")}/merge`, body: { work_ids: [id("A Long Walk")] } }]);
});
