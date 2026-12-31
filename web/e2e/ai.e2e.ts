import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page } from "@playwright/test";
import { bookReady, goToChapter, openSheet, openTitle, showBars, signIn, test } from "./helpers";

// People, story and questions, with a pretend AI service in place of a real one.

/** What the pretend service was sent. */
let asked: string[] = [];
let service: Server;
let address = "";
const NAMES = ["The ferryman", "The lock keeper", "The Mill", "Marsh", "Estuary"];

test.beforeAll(async () => {
  service = createServer((request, response) => {
    let body = "";
    request.on("data", (piece) => (body += piece));
    request.on("end", () => {
      const say = (value: unknown) => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(value));
      };
      if (request.url?.endsWith("/models")) return say({ data: [{ id: "pretend-1" }, { id: "pretend-2" }] });
      const sent = JSON.parse(body) as { messages: { content: string }[]; response_format?: unknown };
      const prompt = sent.messages[1]!.content;
      asked.push(prompt);
      let content = "The ferryman waits [1]. He has done so for years.";
      if (sent.response_format) {
        // The last passage is the one to read; the lamp keeper of the settings test has names of its own.
        const text = prompt.slice(prompt.lastIndexOf("<book>"));
        const met = /Farrow Point/.test(text) ? ["Marta Quill"] : NAMES.filter((name) => text.includes(name));
        content = JSON.stringify({
          summary: `Read of ${met.join(" and ")}.`,
          names: met.map((name) => ({ known: "", name, kind: /Mill|Marsh|Estuary/.test(name) ? "place" : "person", also: [], note: `Known from the river: ${name}.`, ties: [] })),
        });
      }
      say({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 2000, completion_tokens: 100, total_tokens: 2100 } });
    });
  });
  await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
  address = `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`;
});
test.afterAll(() => new Promise<void>((done) => void service.close(() => done())));

async function administrator(page: Page) {
  const login = await page.request.post("/api/auth/login", { data: { username: "reader", password: "correct-horse", device_name: "e2e ai" } });
  const { token } = (await login.json()) as { token: string };
  return { authorization: `Bearer ${token}` };
}

/** The service set up as an administrator would, and nothing read yet. */
async function ready(page: Page, on = true) {
  const headers = await administrator(page);
  for (const book of ((await (await page.request.get("/api/ai/books", { headers })).json()) as { books: { edition_id: string }[] }).books) {
    await page.request.delete(`/api/editions/${book.edition_id}/ai`, { headers });
  }
  const data = on ? { provider: "custom", base_url: address, api_key: "sk-pretend", model: "pretend-1", price_in: 1, price_out: 5 } : { provider: null };
  expect((await page.request.put("/api/ai", { headers, data })).ok()).toBe(true);
  asked = [];
  return headers;
}

/** Where there is room the panel stands beside the page, and stays there when a place is gone to. */
const isWide = (page: Page) => page.viewportSize()!.width >= 1000;
const gone = (page: Page) => expect(page.locator(".companion")).toHaveCount(isWide(page) ? 1 : 0);
async function putAway(page: Page) {
  await page.locator(".companion").getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".companion")).toHaveCount(0);
}

test.afterEach(async ({ page }) => void (await ready(page, false)));

test("an administrator sets a service up, tests it and turns it off", async ({ page }) => {
  await ready(page, false);
  await page.goto("/#/library");
  await page.getByLabel("User name").fill("reader");
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.goto("#/settings");
  const card = page.getByRole("region", { name: "AI", exact: true });
  await card.getByRole("button", { name: "Set up" }).click();
  await card.getByLabel("Service").selectOption({ label: "Another service" });
  await card.getByLabel("Address").fill(address);
  await card.getByLabel("Key").fill("sk-pretend");
  await expect(card.getByLabel("Model", { exact: true })).toHaveValue("pretend-1");
  await card.getByLabel("$ per million tokens in").fill("1");
  await card.getByLabel("$ per million tokens out").fill("5");
  await card.getByLabel("Most to spend").fill("2");
  await card.getByRole("button", { name: "Test", exact: true }).click();
  await expect(card.getByText(/It works: .*Marta Quill/)).toBeVisible();
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByText("Another service · pretend-1")).toBeVisible();
  await expect(card.getByText(/of \$2\.00/)).toBeVisible();
  // Which plan it is, and what was used for what.
  await expect(card.getByRole("group", { name: "Plan" })).toContainText("Paid by use");
  const used = card.getByRole("group", { name: "Used this month" });
  await expect(used).toContainText(/This month: \d+ requests? · /);
  await expect(used.getByText("Tests in these settings")).toBeVisible();
  // Google has a free plan beside the paid one, and has to be told apart by hand.
  await card.getByRole("button", { name: "Change" }).click();
  await card.getByLabel("Service").selectOption({ label: "Google Gemini" });
  await card.getByLabel("Plan the key is on").selectOption({ label: "Free plan" });
  await expect(card.getByLabel("Most to spend")).toHaveCount(0);
  await card.getByLabel("Plan the key is on").selectOption({ label: "Paid plan, with billing set up" });
  await expect(card.getByLabel("Most to spend")).toBeVisible();
  await card.getByRole("button", { name: "Cancel" }).click();
  // The key is not handed out again.
  await card.getByRole("button", { name: "Change" }).click();
  await expect(card.getByLabel("Key")).toHaveValue("");
  await expect(card.getByLabel("Key")).toHaveAttribute("placeholder", "The key you gave before");
  await expect(card.getByLabel("Model", { exact: true })).toHaveValue("pretend-1");
  await card.getByRole("button", { name: "Cancel" }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await card.getByRole("button", { name: "Turn off" }).click();
  await expect(card.getByRole("button", { name: "Set up" })).toBeVisible();
});

test("a book is prepared, and shows who has been met and nothing of what comes", async ({ page }) => {
  await ready(page);
  await signIn(page);
  await openSheet(page, "The River Book");
  const ahead = page.getByRole("dialog", { name: "The River Book" }).getByRole("region", { name: "People and story" });
  await expect(ahead.getByText(/This costs about \$0\.\d\d, once\./)).toBeVisible();
  await expect(ahead.getByText(/sent to 127\.0\.0\.1/)).toBeVisible();
  await ahead.getByRole("button", { name: "Prepare" }).click();
  await expect(ahead.getByText(/^Ready\./)).toBeVisible({ timeout: 30_000 });

  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 1\. Source/);
  await showBars(page);
  await page.getByRole("button", { name: "People, story and questions" }).click();
  const panel = page.locator(".companion");
  await expect(panel.getByText("Nobody yet. The list grows as you read.")).toBeVisible();
  await putAway(page);

  await goToChapter(page, /Chapter 5\. Estuary/);
  await showBars(page);
  await page.getByRole("button", { name: "People, story and questions" }).click();
  await panel.getByRole("button", { name: /^The ferryman/ }).first().click();
  await expect(panel.getByText("Known from the river: The ferryman.")).toBeVisible();
  await panel.getByRole("button", { name: "Everyone so far" }).click();
  await panel.getByRole("button", { name: "Places" }).click();
  await expect(panel.getByRole("button", { name: /^The Mill/ })).toBeVisible();
  await expect(panel.getByText("Estuary")).toHaveCount(0);

  // What happened so far, the latest first, each with the way there.
  await panel.getByRole("button", { name: "Story" }).click();
  await expect(panel.getByText(/^Read of/).first()).toBeVisible();
  asked = [];
  await panel.getByRole("button", { name: "What just happened?" }).click();
  await expect(panel.getByText(/The ferryman waits/)).toBeVisible();
  await expect(panel.getByText("2.1k tokens · less than $0.01")).toBeVisible();
  // The page asked from is the last the service is given.
  expect(asked).toHaveLength(1);
  expect(asked[0]).not.toContain("Chapter 6. Sea");

  await panel.getByRole("button", { name: "Ask", exact: true }).first().click();
  await panel.getByLabel("Your question").fill("Who waits by the water?");
  await panel.getByLabel("Your question").press("Enter");
  await expect(panel.getByRole("heading", { name: "Who waits by the water?" })).toBeVisible();
  const cite = panel.getByRole("button", { name: /^Go to where it says so/ });
  await cite.click();
  await gone(page);
  await expect(page.getByRole("button", { name: /^Back to/ }).first()).toBeVisible();
});

test.describe("with notes made up for the test", () => {
  // WebKit hides the requests of a page a service worker controls from the test's routes.
  test.use({ serviceWorkers: "block" });
  test("people already met are underlined, and a tap tells who they are", async ({ page }) => {
    const headers = await ready(page);
    const { works } = (await (await page.request.get("/api/works", { headers })).json()) as { works: { title: string; editions: { id: string }[] }[] };
    const book = works.find((work) => work.title === "The River Book")!.editions[0]!.id;
    // Nobody in this book has a name; the heading of chapter 2 passes for one.
    const name = "Upper Reaches";
    await signIn(page);
    await openTitle(page, "The River Book", "Read");
    await bookReady(page);
    await goToChapter(page, /Chapter 2\. Upper Reaches/);
    const chapter = async () => {
      for (const each of page.frames()) {
        if (each === page.mainFrame()) continue;
        const seen = await each.evaluate(() => (frameElement as HTMLElement | null)?.style.visibility !== "hidden" && Boolean(document.querySelector("p"))).catch(() => false);
        if (seen) return each;
      }
      return null;
    };
    await page.route(/\/ai\/notes$/, (route) =>
      route.fulfill({
        json: {
          source: book, audio: false, model: "pretend-1", state: "done", done: 1, total: 1, sections: ["OEBPS/c1.xhtml", "OEBPS/c2.xhtml"],
          parts: [{ start: [0, 0], end: [0, 10], summary: "A start." }],
          names: [{ id: 7, kind: "person", names: [{ part: 0, text: name }], called: [{ part: 0, text: name }], notes: [{ part: 0, text: "Keeps the boats." }], ties: [], seen: [[1, 11]] }],
        },
      }),
    );
    await page.reload();
    await bookReady(page);
    const lined = async () =>
      (await chapter())?.evaluate(() => {
        const marks = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get("earmark-names");
        return [...(marks ?? [])].map((range) => {
          const box = range.getClientRects()[0]!;
          return { text: range.toString(), x: box.left + box.width / 2, y: box.top + box.height / 2 };
        });
      });
    await expect.poll(async () => (await lined())?.map((each) => each.text), { timeout: 15_000 }).toEqual([name]);
    const [mark] = (await lined())!;
    const box = (await (await (await chapter())!.frameElement()).boundingBox())!;
    await page.mouse.click(box.x + mark!.x, box.y + mark!.y);
    const card = page.getByRole("dialog", { name: `Who is ${name}?` });
    await expect(card.getByText("Keeps the boats.")).toBeVisible();
    await card.getByRole("button", { name: "Close" }).click();

    // With the panel beside the page, that is where it is told.
    if (isWide(page)) {
      await showBars(page);
      await page.getByRole("button", { name: "People, story and questions" }).click();
      await expect.poll(async () => (await lined())?.length).toBe(1);
      await page.waitForTimeout(800);
      const [moved] = (await lined())!;
      const now = (await (await (await chapter())!.frameElement()).boundingBox())!;
      await page.mouse.click(now.x + moved!.x, now.y + moved!.y);
      await expect(page.locator(".companion").getByRole("heading", { name })).toBeVisible();
      await expect(card).toHaveCount(0);
      await putAway(page);
    }

    // Whoever does not want the lines turns them off.
    await showBars(page);
    await page.getByRole("button", { name: "Display settings" }).click();
    await page.getByRole("switch", { name: "Underline people" }).click();
    await expect.poll(async () => (await lined())?.length).toBe(0);
  });

  test("the panel beside the page goes along with it", async ({ page }) => {
    test.skip(!isWide(page), "there is no room beside the page");
    const headers = await ready(page);
    const { works } = (await (await page.request.get("/api/works", { headers })).json()) as { works: { title: string; editions: { id: string }[] }[] };
    const book = works.find((work) => work.title === "The River Book")!.editions[0]!.id;
    const met = (id: number, name: string, kind: string, chapters: number[]) => ({
      id, kind, names: [{ part: 0, text: name }], called: [{ part: 0, text: name }], notes: [{ part: 0, text: `Something about ${name}.` }], ties: [], seen: chapters.map((each) => [each, 20]),
    });
    await page.route(/\/ai\/notes$/, (route) =>
      route.fulfill({
        json: {
          source: book, audio: false, model: "pretend-1", state: "done", done: 1, total: 1, sections: [1, 2, 3, 4].map((each) => `OEBPS/c${each}.xhtml`),
          parts: [{ start: [0, 0], end: [0, 10], summary: "The boats set out." }],
          names: [met(0, "Ada", "person", [1]), met(1, "Bren", "person", [2]), met(2, "The Weir", "place", [1, 2])],
        },
      }),
    );
    await signIn(page);
    await openTitle(page, "The River Book", "Read");
    await bookReady(page);
    // Chapter 2 waits unseen beside the start of chapter 3 while the text is made larger.
    await goToChapter(page, /Chapter 3\./);
    await showBars(page);
    await page.getByRole("button", { name: "Display settings" }).click();
    await page.getByRole("button", { name: "Larger text" }).click();
    await page.keyboard.press("Escape");
    await showBars(page);
    const stage = page.locator(".reader-stage");
    const whole = (await stage.boundingBox())!.width;
    await page.getByRole("button", { name: "People, story and questions" }).click();
    const here = page.locator(".companion .ai-page .ai-people b");
    await expect(here).toHaveText(["The Weir", "Bren"]);
    await expect.poll(async () => (await stage.boundingBox())!.width).toBeLessThan(whole - 300);
    await goToChapter(page, /Chapter 2\./);
    await expect(here).toHaveText(["Ada", "The Weir"]);
    await expect(page.locator(".companion")).toContainText("The boats set out.");
    await goToChapter(page, /Chapter 3\./);
    await expect(here).toHaveText(["The Weir", "Bren"]);
    await goToChapter(page, /Chapter 4\./);
    await expect(page.locator(".companion")).toContainText("Nobody you have met is named here.");
    // It is there again the next time.
    await page.reload();
    await bookReady(page);
    await expect(page.locator(".companion")).toBeVisible();
    await page.locator(".companion").getByRole("button", { name: "Close" }).click();
    await expect.poll(async () => (await stage.boundingBox())!.width).toBeCloseTo(whole, 0);
  });
});

test("a name on the page is asked about, and a service in trouble says so", async ({ page }) => {
  await ready(page);
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 2\. Upper Reaches/);
  await expect(async () => {
    const frame = page.frames().find((each) => each !== page.mainFrame() && each.url() !== "about:blank");
    for (const each of page.frames()) {
      if (each === page.mainFrame()) continue;
      await each
        .evaluate(() => {
          if ((frameElement as HTMLElement | null)?.style.visibility === "hidden") return;
          const node = document.querySelector("p")!.firstChild as Text;
          const words = /^\S+ \S+/.exec(node.data)![0];
          getSelection()!.setBaseAndExtent(node, 0, node, words.length);
          document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
        })
        .catch(() => {});
    }
    expect(frame).toBeTruthy();
    await expect(page.getByRole("button", { name: "Who's this?" })).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  await page.getByRole("button", { name: "Who's this?" }).click();
  const card = page.getByRole("dialog", { name: /^Who is/ });
  await expect(card.getByText(/The ferryman waits/)).toBeVisible();
  await card.getByRole("button", { name: "Close" }).click();
  await expect(card).toHaveCount(0);

  // The month's money is spent.
  const headers = await administrator(page);
  await page.request.put("/api/ai", { headers, data: { provider: "custom", base_url: address, model: "pretend-1", price_in: 1, price_out: 5, month_limit: 0 } });
  await showBars(page);
  await page.getByRole("button", { name: "People, story and questions" }).click();
  const panel = page.locator(".companion");
  await panel.getByRole("button", { name: "Story" }).click();
  await panel.getByRole("button", { name: "The story so far" }).click();
  await expect(panel.getByRole("alert")).toContainText("limit");
});

test("where there is no service, nothing about it shows", async ({ page }) => {
  await ready(page, false);
  await signIn(page);
  await openSheet(page, "The River Book");
  await expect(page.getByRole("region", { name: "People and story" })).toHaveCount(0);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await showBars(page);
  await expect(page.getByRole("button", { name: "Contents" })).toBeVisible();
  await expect(page.getByRole("button", { name: "People, story and questions" })).toHaveCount(0);
});

test("a PDF is asked about by its pages", async ({ page }) => {
  await ready(page);
  await signIn(page);
  await openTitle(page, "Field Notes", "Read");
  await expect(page.locator(".pdf-page canvas:visible").first()).toBeVisible({ timeout: 30_000 });
  await showBars(page);
  const jump = page.getByRole("textbox", { name: "Go to page" });
  await jump.fill("3");
  await jump.press("Enter");
  await showBars(page);
  await page.getByRole("button", { name: "People, story and questions" }).click();
  const panel = page.locator(".companion");
  await panel.getByRole("button", { name: "Ask", exact: true }).first().click();
  await panel.getByLabel("Your question").fill("What are the quiet habits of rivers?");
  await panel.getByLabel("Your question").press("Enter");
  const cite = panel.getByRole("button", { name: /^Go to where it says so, Page [123]$/ });
  await expect(cite).toBeVisible();
  expect(asked.join("\n")).toContain("Section 3");
  expect(asked.join("\n")).not.toContain("Section 4");
  await cite.click();
  await gone(page);
});

test.describe("listening", () => {
  // WebKit hides the requests of a page a service worker controls from the test's routes.
  test.use({ serviceWorkers: "block" });
  test("the player knows who has been heard of so far", async ({ page }) => {
    // The library has no real pair, so the page is told of one, and of what was found in it.
    const headers = await ready(page);
    const { works } = (await (await page.request.get("/api/works", { headers })).json()) as { works: { title: string; editions: { id: string }[] }[] };
    const id = (title: string) => works.find((work) => work.title === title)!.editions[0]!.id;
    const [book, audio] = [id("The River Book"), id("Night Crossing")];
    await page.route(/\/api\/editions\/[^/]+\/alignments$/, (route) => route.fulfill({ json: [{ ebook_edition_id: book, audio_edition_id: audio, format: "books-align-1" }] }));
    const map = { version: 1, resources: [{ href: "OEBPS/c1.xhtml", chars: 4000 }], points: Array.from({ length: 40 }, (_, at) => [0, at * 100, at * 1000]) };
    await page.route(/\/api\/alignments\/[^/]+\/[^/]+$/, (route) => route.fulfill({ json: { format: "books-align-1", map } }));
    const met = (part: number, name: string, seen: number[]) => ({
      id: part,
      kind: "person",
      names: [{ part, text: name }],
      called: [{ part, text: name }],
      notes: [{ part, text: `${name} is heard of.` }],
      ties: [],
      seen: seen.map((ms) => [0, ms]),
    });
    await page.route(/\/ai\/notes$/, (route) =>
      route.fulfill({
        json: {
          source: book, audio: true, model: "pretend-1", state: "done", done: 2, total: 2, sections: [],
          parts: [{ start: [0, 0], end: [0, 1000], summary: "A boat sets out." }, { start: [0, 1000], end: [0, 9_000_000], summary: "It sinks." }],
          names: [met(0, "The skipper", [200, 800]), met(1, "The thief", [900])],
        },
      }),
    );
    await signIn(page);
    await openTitle(page, "Night Crossing", "Listen");
    await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
    for (let press = 0; press < 2; press += 1) await page.getByRole("button", { name: "Forward 30 seconds" }).click();
    await page.getByRole("button", { name: "People, story and questions" }).click();
    const panel = page.getByRole("dialog", { name: "About this book" });
    await expect(panel.getByRole("button", { name: /^The skipper/ })).toBeVisible();
    await expect(panel.getByText("The thief")).toHaveCount(0);
    await panel.getByRole("button", { name: "Story" }).click();
    await expect(panel.getByText("A boat sets out.")).toBeVisible();
    await expect(panel.getByText("It sinks.")).toHaveCount(0);
    await panel.getByRole("button", { name: "From 0:00" }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator(".times span").first()).toHaveText(/^0:0/);
  });
});
