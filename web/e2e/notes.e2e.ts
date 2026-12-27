import { expect } from "@playwright/test";
import { check, keepsFocus } from "./axe";
import { bookReady, expectInBook, signIn, test, userFor } from "./helpers";

// Marks made "on another device" are pushed straight to the server, so the
// test does not depend on selecting text, and are deleted again at the end.

const id = (project: string, n: number) => {
  const tail = Array.from(project, (letter) => letter.charCodeAt(0).toString(16)).join("").padEnd(12, "0").slice(0, 12);
  return `0000000${n}-0000-4000-8000-${tail}`;
};

test("highlights and notes from every book are listed, filtered, and open the book at the place", async ({ page, request }) => {
  const project = test.info().project.name;
  const other = await (
    await request.post("api/auth/login", {
      data: { username: userFor(project), password: "correct-horse", device_name: "tablet", platform: "ios" },
    })
  ).json();
  const headers = { authorization: `Bearer ${other.token}` };
  const works = (await (await request.get("api/works", { headers })).json()).works as {
    title: string;
    editions: { id: string; kind: string }[];
  }[];
  const editionOf = (title: string, kind: string) =>
    works.find((work) => work.title === title)!.editions.find((edition) => edition.kind === kind)!.id;
  const river = editionOf("The River Book", "epub");
  const notes = editionOf("Field Notes", "pdf");
  const now = Date.now();
  const rows = [
    {
      id: id(project, 1),
      edition_id: river,
      kind: "note",
      color: "pink",
      text: "Remember the herons",
      locator: {
        href: "OEBPS/c4.xhtml",
        type: "application/xhtml+xml",
        title: "Chapter 4. Marsh",
        locations: { progression: 0, totalProgression: 0.5 },
        text: { highlight: "Chapter 4. Marsh", before: "", after: "" },
      },
    },
    {
      id: id(project, 2),
      edition_id: river,
      kind: "highlight",
      color: "blue",
      text: null,
      locator: {
        href: "OEBPS/c2.xhtml",
        type: "application/xhtml+xml",
        title: "Chapter 2. Upper Reaches",
        locations: { progression: 0, totalProgression: 0.17 },
        text: { highlight: "Chapter 2. Upper Reaches", before: "", after: "" },
      },
    },
    {
      id: id(project, 3),
      edition_id: notes,
      kind: "bookmark",
      color: null,
      text: null,
      locator: { href: "publication.pdf", type: "application/pdf", locations: { fragments: ["page=2"], position: 2 } },
    },
  ];
  const push = (deleted: boolean, at: number) =>
    request.post("api/sync/push", {
      headers,
      data: { progress: [], annotations: rows.map((row) => ({ ...row, created_at: now, updated_at: at, deleted })) },
    });
  expect((await push(false, now)).ok()).toBe(true);

  try {
    await signIn(page);
    await page.getByRole("button", { name: "Highlights and notes" }).click();
    await expect(page.getByRole("heading", { name: "Highlights and notes" })).toBeVisible();
    const river$ = page.getByRole("region", { name: "The River Book" });
    const notes$ = page.getByRole("region", { name: "Field Notes" });
    await expect(river$.getByText("Remember the herons")).toBeVisible();
    await expect(river$.getByText("Chapter 2. Upper Reaches").first()).toBeVisible();
    await expect(notes$.getByText("Page 2")).toBeVisible();
    await check(page, "highlights and notes, with marks");

    // By colour: the blue highlight goes, and so does the bookmark, which has no colour.
    await page.getByRole("button", { name: "Pink" }).click();
    await expect(river$.getByText("Remember the herons")).toBeVisible();
    await expect(river$.locator(".notes-mark")).toHaveCount(1);
    await expect(notes$).toHaveCount(0);
    await page.getByRole("button", { name: "Any colour" }).click();

    // By kind and by book.
    await page.getByRole("group", { name: "Kind" }).getByRole("button", { name: "Bookmarks" }).click();
    await expect(river$).toHaveCount(0);
    await expect(notes$.locator(".notes-mark")).toHaveCount(1);
    await page.getByRole("button", { name: "Show everything" }).click();
    await page.getByLabel("Book", { exact: true }).selectOption({ label: "The River Book" });
    await expect(notes$).toHaveCount(0);
    await expect(river$.locator(".notes-mark")).toHaveCount(2);
    await page.getByRole("button", { name: "Show everything" }).click();

    // With marks to show, the filters still fit the narrowest phone (the 320-point walk only sees this screen empty).
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 568 });
    const off = await page.evaluate(() =>
      [...document.querySelectorAll(".notes-filters button, .notes-filters select, .notes-filters input")]
        .map((control) => ({ name: control.textContent, box: control.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0 && (box.left < -0.5 || box.right > window.innerWidth + 0.5))
        .map(({ name, box }) => `${name} (${Math.round(box.left)} to ${Math.round(box.right)})`),
    );
    expect(off, "filters off the edge at 320 points").toEqual([]);
    await page.setViewportSize(size);

    // By words, in the note as well as the quote.
    await page.getByRole("searchbox", { name: "Search highlights and notes" }).fill("herons");
    await expect(page.locator(".notes-mark")).toHaveCount(1);
    await page.getByRole("searchbox", { name: "Search highlights and notes" }).fill("no such words anywhere");
    await expect(page.getByText("Nothing matches.")).toBeVisible();
    await page.getByRole("searchbox", { name: "Search highlights and notes" }).fill("herons");

    // The note and its colour can be changed here, and a deleted mark brought back.
    await river$.getByRole("button", { name: "Edit note" }).click();
    const editor = page.getByRole("dialog", { name: "Note" });
    await expect(editor.getByRole("textbox", { name: "Note" })).toBeFocused();
    await check(page, "note editor");
    await keepsFocus(page, editor, "the note editor");
    // Escape puts it away and gives the keyboard back to the button that opened it.
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
    await expect(river$.getByRole("button", { name: "Edit note" })).toBeFocused();
    await page.keyboard.press("Enter");
    await editor.getByRole("button", { name: "Green" }).click();
    await editor.getByRole("textbox", { name: "Note" }).fill("Remember the herons at dusk");
    await editor.getByRole("button", { name: "Save" }).click();
    await expect(river$.getByText("Remember the herons at dusk")).toBeVisible();
    await page.getByRole("group", { name: "Colour" }).getByRole("button", { name: "Pink" }).click();
    await expect(page.getByText("Nothing matches.")).toBeVisible();
    await page.getByRole("group", { name: "Colour" }).getByRole("button", { name: "Green" }).click();
    await expect(page.locator(".notes-mark")).toHaveCount(1);
    await page.getByRole("button", { name: "Any colour" }).click();
    await river$.getByRole("button", { name: "Delete highlight" }).click();
    await expect(page.locator(".notes-mark")).toHaveCount(0);
    await page.locator(".toast", { hasText: "Highlight and its note deleted" }).getByRole("button", { name: "Undo" }).click();
    await expect(river$.getByText("Remember the herons at dusk")).toBeVisible();

    // As a picture to share: it downloads where nothing can be shared to.
    await river$.getByRole("button", { name: "Make a quote card" }).click();
    const card = page.getByRole("dialog", { name: "Quote card" });
    await card.getByRole("button", { name: "Night" }).click();
    await card.locator("canvas").screenshot({ path: test.info().outputPath("quote-card.png") });
    await check(page, "quote card");
    await page.evaluate(() => Object.defineProperty(navigator, "canShare", { value: undefined, configurable: true }));
    const [picture] = await Promise.all([page.waitForEvent("download"), card.locator(".button.primary").click()]);
    expect(picture.suggestedFilename()).toBe("quote.png");
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    // Picking one opens the book there.
    await page.locator(".notes-mark").click();
    await bookReady(page);
    await expectInBook(page, /Chapter 4\. Marsh/);

    // And a bookmark in a PDF opens its page.
    await page.goto("#/notes");
    await notes$.locator(".notes-mark").click();
    await expect(page.getByLabel("Go to page")).toHaveValue("2");
  } finally {
    await push(true, Date.now() + 1);
  }
});
