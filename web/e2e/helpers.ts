import { expect, test as base, type Frame, type Page } from "@playwright/test";

/** `test`, with what the page logged printed when a test fails. */
export const test = base.extend<{ pageLog: void }>({
  pageLog: [
    async ({ page }, use, info) => {
      const lines: string[] = [];
      // Faults nothing caught: an error thrown in the page, or a promise that failed with nobody waiting.
      const faults: string[] = [];
      page.on("console", (message) => {
        // "ResizeObserver loop" is the browser saying a layout took two passes, not a fault.
        if (
          message.type() === "error" &&
          /^(uncaught:|unhandled rejection:|Unhandled:|A screen failed:)/.test(message.text()) &&
          !/ResizeObserver loop/.test(message.text())
        ) {
          faults.push(message.text().slice(0, 600));
        }
        // Two warnings every chapter frame gives in Firefox, and which mean nothing here.
        if (/sandbox attribute|Layout was forced/.test(message.text())) return;
        if (message.type() === "error" || message.type() === "warning") lines.push(`[${message.type()}] ${message.text().slice(0, 1500)}`);
      });
      // Where an uncaught error came from, which the browser's own report leaves out.
      await page.addInitScript(() => {
        window.addEventListener("error", (event) => console.error("uncaught:", event.message, event.error?.stack ?? ""));
        window.addEventListener("unhandledrejection", (event) => {
          // Giving up a request on leaving a screen is not a fault.
          if (event.reason?.name === "AbortError") return;
          console.error("unhandled rejection:", String(event.reason), event.reason?.stack ?? "");
        });
      });
      page.on("pageerror", (error) => {
        lines.push(`[page error] ${error.message}`);
        faults.push(`page error: ${error.message}\n${error.stack?.split("\n").slice(0, 4).join("\n") ?? ""}`);
      });
      page.on("requestfailed", (request) => lines.push(`[request failed] ${request.url()} ${request.failure()?.errorText ?? ""}`));
      await use();
      // A test that passes while the page throws behind it has not passed.
      if (info.status === info.expectedStatus) expect.soft([...new Set(faults)], "faults nothing in the page handled").toEqual([]);
      if (info.status !== info.expectedStatus) {
        // The report's files cannot always be fetched, so the log says what was on screen.
        const screen = await page.locator("body").ariaSnapshot({ timeout: 3000 }).catch(() => "(could not be read)");
        console.log(
          `--- "${info.title}" (${info.project.name}) failed.\nOn screen:\n${screen.split("\n").slice(0, 70).join("\n")}\nLogged by the page:\n  ${lines.slice(-25).join("\n  ") || "(nothing)"}\n---`,
        );
      }
    },
    { auto: true },
  ],
});


/** The account this browser set-up reads as (made in global-setup.ts). */
export const userFor = (project: string) => `reader-${project}`;

/** From the first screen, which is about the book in hand, to all of them. */
export async function toLibrary(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Library" }).click();
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
}

export async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("User name").fill(userFor(test.info().project.name));
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await toLibrary(page);
}

/** The server's own administrator, whose library page also adds and links books. */
export async function signInAsAdministrator(page: Page) {
  await page.goto("/");
  await page.getByLabel("User name").fill("reader");
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Sign in" }).click();
  await toLibrary(page);
}

/** Opens a title's sheet in the library. */
export async function openSheet(page: Page, title: string) {
  const sheet = page.getByRole("dialog", { name: title });
  // Coming back from a book lands on its sheet, so it may be open already.
  await expect(page.locator(".work").first()).toBeVisible();
  if (!(await sheet.isVisible())) await page.locator(".work", { hasText: title }).first().click();
  await expect(sheet).toBeVisible();
}

/** Opens a title from the library with the sheet's Read or Listen button. */
export async function openTitle(page: Page, title: string, how: "Read" | "Listen") {
  await openSheet(page, title);
  // Once a title has been started, its button reads Continue or Resume.
  const name = how === "Read" ? /^(Read|Continue)$/ : /^(Listen|Resume)$/;
  await page.getByRole("dialog", { name: title }).getByRole("button", { name }).click();
}

export async function bookReady(page: Page) {
  await expect(page.locator(".reader-loading")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator(".reader iframe").first()).toBeAttached();
}

/** The reader's top bar hides while reading; a tap in the middle of the page brings it back. */
export async function showBars(page: Page) {
  const bar = page.locator(".reader-bar.top");
  const size = page.viewportSize()!;
  // Arriving at a new place hides the bars again, so a tap made while the
  // page is still settling may need repeating.
  await expect(async () => {
    if ((await bar.getAttribute("data-visible")) !== "true") await page.mouse.click(size.width / 2, size.height / 2);
    await expect(bar).toHaveAttribute("data-visible", "true", { timeout: 1500 });
  }).toPass({ timeout: 20_000 });
}

export async function goToChapter(page: Page, name: RegExp) {
  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("dialog").getByRole("button", { name }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectInBook(page, name);
}

/** The frame showing the page of the book that is on screen, and a paragraph fully in view in it. */
async function paragraphOnScreen(page: Page): Promise<{ x: number; y: number; width: number }> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    for (const frame of page.frames() as Frame[]) {
      if (frame === page.mainFrame()) continue;
      const element = await frame.frameElement().catch(() => null);
      const outer = await element?.boundingBox();
      if (!element || !outer || !(await element.isVisible())) continue;
      const view = page.viewportSize()!;
      const inner = await frame
        .evaluate(
          ([left, top, width, height]) => {
            for (const paragraph of document.querySelectorAll("p")) {
              // The first line of the paragraph, wherever its column is.
              const line = paragraph.getClientRects()[0];
              if (!line) continue;
              const x = left! + line.left;
              const y = top! + line.top;
              if (x >= 0 && x + line.width <= width! && y > 90 && y + line.height < height! - 120 && line.width > 120) {
                // On a line of its words, not between two: the browser cannot tell there which is meant.
                const words = document.createRange();
                words.selectNodeContents(paragraph);
                const lines = [...words.getClientRects()].filter((each) => each.top >= line.top - 2 && each.bottom <= line.bottom + 2 && each.width > 100);
                const middle = lines[Math.floor(lines.length / 2)] ?? line;
                return { x: line.left, y: middle.top + middle.height / 2, width: line.width };
              }
            }
            return null;
          },
          [outer.x, outer.y, view.width, view.height],
        )
        .catch(() => null);
      if (inner) return { x: outer.x + inner.x, y: outer.y + inner.y, width: inner.width };
    }
    await page.waitForTimeout(250);
  }
  throw new Error("No paragraph of the book is on screen.");
}

/** Drags across the start of a paragraph on screen, as a reader selecting a few words would. */
export async function selectWords(page: Page) {
  const line = await paragraphOnScreen(page);
  // Whole pixels: with a part of one, Chromium as a phone moves the start of the selection along with its end.
  const from = Math.round(line.x + 6);
  const to = Math.round(line.x + Math.min(line.width - 6, 180));
  line.y = Math.round(line.y);
  await page.mouse.move(from, line.y);
  await page.mouse.down();
  await page.mouse.move((from + to) / 2, line.y, { steps: 6 });
  await page.mouse.move(to, line.y, { steps: 6 });
  await page.mouse.up();
}

/**
 * Waits until some text of the book is on screen, whichever of the reader's
 * chapter frames holds it.
 */
export async function expectInBook(page: Page, text: string | RegExp) {
  await expect
    .poll(
      async () => {
        const view = page.viewportSize()!;
        for (const frame of page.frames()) {
          if (frame === page.mainFrame()) continue;
          // Readium keeps the chapters either side loaded and hidden in the same place.
          const element = await frame.frameElement().catch(() => null);
          const hidden = await element?.evaluate((node) => (node as HTMLElement).style.visibility === "hidden").catch(() => true);
          if (!element || hidden) continue;
          // The words themselves, not their paragraph: one that runs over the page is measured by its first part only.
          const at = await frame
            .getByText(text)
            .first()
            .evaluate(
              (node, [source, flags]) => {
                const found = new RegExp(source!, flags).exec(node.textContent ?? "");
                if (!found) return null;
                const range = document.createRange();
                const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
                const end = found.index + found[0].length;
                let passed = 0;
                let begun = false;
                for (let each = walker.nextNode() as Text | null; each; each = walker.nextNode() as Text | null) {
                  if (!begun && found.index < passed + each.length) {
                    range.setStart(each, found.index - passed);
                    begun = true;
                  }
                  if (end <= passed + each.length) {
                    range.setEnd(each, end - passed);
                    break;
                  }
                  passed += each.length;
                }
                const box = range.getClientRects()[0];
                return box ? { x: box.x, y: box.y, width: box.width, height: box.height, across: innerWidth } : null;
              },
              typeof text === "string"
                ? [text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), "i"]
                : [text.source, text.flags],
              { timeout: 500 },
            )
            .catch(() => null);
          const place = await element.boundingBox().catch(() => null);
          if (!at || !place) continue;
          const scale = at.across > 0 ? place.width / at.across : 1;
          const left = place.x + at.x * scale;
          const top = place.y + at.y * scale;
          if (left + at.width * scale > 0 && left < view.width && top + at.height * scale > 0 && top < view.height) return true;
        }
        return false;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
}

/** The height in pixels of the first letter of the first paragraph on screen: how big the text is drawn. */
export async function letterHeight(page: Page): Promise<number> {
  let tallest = 0;
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    const element = await frame.frameElement().catch(() => null);
    if (!element || !(await element.isVisible().catch(() => false))) continue;
    const height = await frame
      .evaluate(() => {
        const node = document.querySelector("p")?.firstChild;
        if (!node || node.nodeType !== Node.TEXT_NODE) return 0;
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, 1);
        return range.getBoundingClientRect().height;
      })
      .catch(() => 0);
    tallest = Math.max(tallest, height);
  }
  return tallest;
}

/** A style property set on the root of the chapter frame on screen, such as one of Readium's settings. */
export async function rootStyle(page: Page, name: string): Promise<string> {
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    const element = await frame.frameElement().catch(() => null);
    if (!element || !(await element.isVisible().catch(() => false))) continue;
    const value = await frame.evaluate((property) => document.documentElement.style.getPropertyValue(property), name).catch(() => "");
    if (value) return value;
  }
  return "";
}

/** A voice that makes no sound: it says each sentence in a third of a second and keeps what it was given. */
export async function quietVoice(page: Page) {
  await page.addInitScript(() => {
    const said: string[] = [];
    let timers: number[] = [];
    Object.assign(window, { said });
    class Utterance {
      rate = 1;
      constructor(public text: string) {}
    }
    const voices = ["Ada", "Ben"].map((name) => ({ name, voiceURI: name, lang: "en-GB", localService: true, default: false }));
    const synthesis = {
      getVoices: () => voices,
      addEventListener: () => {},
      removeEventListener: () => {},
      cancel: () => {
        timers.forEach(clearTimeout);
        timers = [];
      },
      speak: (each: Utterance & { onboundary?: (event: object) => void; onend?: () => void; voice?: { name: string } }) => {
        said.push(`${each.voice?.name ?? "usual"} ${each.rate}: ${each.text}`);
        const second = each.text.indexOf(" ") + 1;
        timers.push(setTimeout(() => each.onboundary?.({ name: "word", charIndex: second }), 100) as unknown as number);
        timers.push(setTimeout(() => each.onend?.(), 350) as unknown as number);
      },
    };
    Object.defineProperty(window, "speechSynthesis", { value: synthesis, configurable: true });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Utterance, configurable: true });
  });
}

/** The font the first heading of the chapter on the screen is set in. */
export async function chapterFont(page: Page): Promise<string> {
  for (const frame of page.frames()) {
    const found = await frame
      .evaluate(() => {
        const box = window.frameElement?.getBoundingClientRect();
        const heading = document.querySelector("h1, h2");
        return box && box.width > 0 && getComputedStyle(window.frameElement!).visibility !== "hidden" && heading ? getComputedStyle(heading).fontFamily : null;
      })
      .catch(() => null);
    if (found) return found;
  }
  return "";
}
