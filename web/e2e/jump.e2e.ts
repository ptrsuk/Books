import { expect, type APIRequestContext } from "@playwright/test";
import { bookReady, expectInBook, goToChapter, openTitle, signIn, test, userFor } from "./helpers";

// Another device moves the book that is open here. The reader is asked once
// whether to follow, is told which way the other device went, and is not
// asked again by a device it has just said no to.

async function device(request: APIRequestContext, name: string) {
  const login = await (
    await request.post("api/auth/login", {
      data: { username: userFor(test.info().project.name), password: "correct-horse", device_name: name, platform: "ios" },
    })
  ).json();
  const headers = { authorization: `Bearer ${login.token}` };
  const works = (await (await request.get("api/works", { headers })).json()).works as {
    title: string;
    editions: { id: string; kind: string }[];
  }[];
  const edition = works.find((work) => work.title === "The River Book")!.editions.find((each) => each.kind === "epub")!.id;
  /** Says this device is at the start of a chapter. */
  return async (chapter: number) => {
    const percent = (chapter - 1) / 6;
    const pushed = await request.post("api/sync/push", {
      headers,
      data: {
        progress: [
          {
            edition_id: edition,
            locator: {
              href: `OEBPS/c${chapter}.xhtml`,
              type: "application/xhtml+xml",
              locations: { progression: 0, totalProgression: percent },
            },
            percent,
            finished: false,
            updated_at: Date.now() + 1000,
          },
        ],
      },
    });
    expect(pushed.ok()).toBe(true);
  };
}

test("a move on another device is offered once, says which way it went, and takes no for an answer", async ({ page, request }) => {
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  await goToChapter(page, /Chapter 3\./);
  // Let this device's own place reach the server first.
  await page.waitForTimeout(2500);

  const phone = await device(request, "phone");
  const tablet = await device(request, "tablet");
  const offers = page.locator(".toast", { hasText: /Jump to \d+%\?/ });

  await phone(5);
  await expect(offers).toHaveCount(1);
  await expect(offers).toContainText("Jump to 67%?");
  await expect(offers).toContainText("You read further on another device.");
  await offers.getByRole("button", { name: "Stay here" }).click();
  await expect(offers).toHaveCount(0);

  // The phone reads on. It was told no: it does not ask again.
  await phone(6);
  await page.waitForTimeout(4000);
  await expect(offers).toHaveCount(0);
  await expectInBook(page, /Chapter 3\./);

  // A different device is news, and this one is behind where the page is.
  await tablet(2);
  await expect(offers).toHaveCount(1);
  await expect(offers).toContainText("Jump to 17%?");
  await expect(offers).toContainText("Another device is at an earlier place.");
  await offers.getByRole("button", { name: "Jump" }).click();
  await expectInBook(page, /Chapter 2\./);
  await expect(offers).toHaveCount(0);
});
