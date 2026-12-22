import { expect, type Page } from "@playwright/test";
import { check } from "./axe";
import { signIn, test } from "./helpers";

async function signInAs(page: Page, name: string) {
  await page.goto("/");
  await page.getByLabel("User name").fill(name);
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

/** The server's list of books, answered as if the library folder were empty. */
const emptied = (page: Page) =>
  page.route("**/api/works*", async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...(await answer.json()), total: 0, works: [] } });
  });

test.describe("with nothing in the library", () => {
  // The service worker would answer for the list before the test can.
  test.use({ serviceWorkers: "block" });

  test("an administrator is shown both ways to add books", async ({ page }) => {
    await emptied(page);
    await signInAs(page, "reader");
    await expect(page.getByRole("heading", { name: "No books yet" })).toBeVisible();
    await expect(page.getByText("Put files in the server's library folder.")).toBeVisible();
    await check(page, "the empty library");

    await page.locator(".first-run").getByRole("button", { name: "Add books" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Looking in the folder runs the server's scan; with the list still answered empty, it says nothing was found.
    await page.getByRole("button", { name: "Look in the library folder" }).click();
    await expect(page.getByText("no books were found in it")).toBeVisible({ timeout: 30_000 });
  });

  test("someone else is told who adds them", async ({ page }) => {
    await emptied(page);
    await signIn(page);
    await expect(page.getByRole("heading", { name: "No books here yet" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add books" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Look in the library folder" })).toHaveCount(0);
  });
});

test("a new account is welcomed once, and not after starting a book elsewhere", async ({ page, request }, info) => {
  const admin = await (
    await request.post("api/auth/login", { data: { username: "reader", password: "correct-horse", device_name: "test", platform: "web" } })
  ).json();
  const name = `newcomer-${info.project.name}-${Date.now()}`;
  const made = await request.post("api/users", {
    headers: { authorization: `Bearer ${admin.token}` },
    data: { username: name, password: "correct-horse", is_admin: false },
  });
  expect(made.ok()).toBe(true);
  try {
    await signInAs(page, name);
    const welcome = page.getByRole("region", { name: "Welcome" });
    await expect(welcome).toBeVisible();
    await expect(welcome.getByRole("heading")).toContainText(name);
    await check(page, "the welcome");
    await welcome.getByRole("button", { name: "Got it" }).click();
    await expect(welcome).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".work").first()).toBeVisible();
    await expect(welcome).toHaveCount(0);
  } finally {
    const users = (await (await request.get("api/users", { headers: { authorization: `Bearer ${admin.token}` } })).json()) as { id: string; username: string }[];
    const mine = users.find((user) => user.username === name);
    if (mine) await request.delete(`api/users/${mine.id}`, { headers: { authorization: `Bearer ${admin.token}` } });
  }
});

test.describe("read and listen, for an administrator", () => {
  test.use({ serviceWorkers: "block" });

  test("with no book that has an audiobook, the card says what it is for", async ({ page }) => {
    // As the real server answers with this library.
    await signInAs(page, "reader");
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("region", { name: "Read and listen" })).toContainText("No book here has both an EPUB and an audiobook");
  });

  test("pairs are listed with where each stands, and work can be queued and cancelled", async ({ page }) => {
    // The River Book is given an audiobook, and the queue is played by the test.
    type Job = { id: string; ebook_edition_id: string; audio_edition_id: string; status: string; progress: number; message: string | null; created_at: number; started_at: number | null; heartbeat_at: number | null; finished_at: number | null; worker: string | null };
    let jobs: Job[] = [];
    let aligner: { preparing: boolean; problem: string | null } | null = null;
    let ebook = "";
    await page.route("**/api/works*", async (route) => {
      const answer = await route.fetch();
      const list = await answer.json();
      for (const work of list.works) {
        if (work.title !== "The River Book") continue;
        ebook = work.editions[0].id;
        work.editions.push({ ...work.editions[0], id: "spoken", kind: "audio", mime: "audio/mp4", duration_ms: 3_600_000 });
      }
      await route.fulfill({ response: answer, json: list });
    });
    await page.route("**/api/alignments/jobs**", async (route) => {
      const request = route.request();
      if (request.method() === "POST") {
        const job: Job = { id: `job${jobs.length}`, ebook_edition_id: ebook, audio_edition_id: "spoken", status: "queued", progress: 0, message: null, created_at: Date.now(), started_at: null, heartbeat_at: null, finished_at: null, worker: null };
        jobs = [job, ...jobs];
        return route.fulfill({ status: 201, json: { jobs: [job] } });
      }
      if (request.method() === "DELETE") {
        jobs = jobs.filter((job) => !request.url().endsWith(`/${job.id}`));
        return route.fulfill({ status: 204, body: "" });
      }
      return route.fulfill({ json: { jobs, aligner } });
    });
    await signInAs(page, "reader");
    await page.getByRole("button", { name: "Settings" }).click();
    const card = page.getByRole("region", { name: "Read and listen" });
    await expect(card).toContainText("1 book has an audiobook, 0 lined up");
    await expect(card).toContainText("Not lined up yet.");
    await check(page, "the read and listen card");

    await card.getByRole("button", { name: "Line up: The River Book" }).click();
    await expect(card).toContainText("Waiting for its turn.");

    // An aligner takes it and reports as it goes.
    jobs = jobs.map((job) => ({ ...job, status: "running", progress: 0.42, message: "transcribing", started_at: Date.now(), heartbeat_at: Date.now(), worker: "nas" }));
    await expect(card).toContainText("Listening to the audiobook: 42% (transcribing)", { timeout: 15_000 });
    await expect(card.getByRole("progressbar", { name: "Lining up The River Book" })).toBeVisible();

    await card.getByRole("button", { name: "Cancel: The River Book" }).click();
    await expect(card).toContainText("Not lined up yet.");

    // Queued again, and this time nothing takes it: the card says what is missing.
    await card.getByRole("button", { name: "Line up: The River Book" }).click();
    await expect(card).toContainText("Waiting for its turn.");
    jobs = jobs.map((job) => ({ ...job, created_at: Date.now() - 5 * 60_000 }));
    await expect(card).toContainText("Nothing is lining books up", { timeout: 15_000 });
    await check(page, "the read and listen card with the aligner missing");

    // A server with one built in says itself what is going on.
    aligner = { preparing: true, problem: null };
    await expect(card).toContainText("the server is downloading what it needs to listen", { timeout: 15_000 });
    await expect(card).not.toContainText("Nothing is lining books up");
    aligner = { preparing: false, problem: "the speech model could not be downloaded" };
    await expect(card).toContainText("The server says: the speech model could not be downloaded.", { timeout: 15_000 });
    await check(page, "the read and listen card with trouble");
    aligner = null;

    // It fails, with the aligner's reason.
    jobs = jobs.map((job) => ({ ...job, status: "failed", message: "the audiobook has no sound", finished_at: Date.now() }));
    await expect(card).toContainText("Did not work: the audiobook has no sound", { timeout: 15_000 });
    await expect(card.getByRole("button", { name: "Try again: The River Book" })).toBeVisible();
    // The list is asked for again as the page settles; let that go unanswered.
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});
