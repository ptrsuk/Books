// Telling headings from ordinary text. Plenty of books never say which lines
// are headings: a chapter's name is only a short line in bold, or centred, or
// larger than the rest. What is found here keeps a heading on the same page as
// the text under it, starts chapters on a new page, and makes a table of
// contents for books that came without one.

const NUMBER = "(?:\\d{1,3}|[ivxlc]{1,8}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:[- ]\\w+)?|thirty(?:[- ]\\w+)?|forty(?:[- ]\\w+)?|the first|the second|the third|the last)";
const NUMBERED = new RegExp(`^(?:chapter|part|book|section|act|scene|letter|volume|canto|stave)\\s+${NUMBER}\\b`, "i");
const NAMED = /^(?:prologue|epilogue|introduction|foreword|preface|afterword|conclusion|acknowledge?ments|appendix(?:\s+\w{1,3})?|glossary|bibliography|index|interlude|postscript)[.:]?$/i;

/** True for "Chapter 4", "PART TWO: The Sea", "Epilogue": lines that say what they are. */
export function saysChapter(text: string): boolean {
  const line = text.trim();
  if (line.length > 90) return false;
  if (NAMED.test(line)) return true;
  const found = NUMBERED.exec(line);
  if (!found) return false;
  const rest = line.slice(found[0].length);
  // "Chapter 4", "Chapter 4. The Whale"; not "Part one of the plan was simple, and" in running text.
  return rest === "" || /^\s*[.:–—-]/.test(rest) || (/^\s+\p{Lu}/u.test(rest) && !/[.,;]$/.test(rest));
}

/** What a line looks like beside the text around it. */
export interface Look {
  text: string;
  /** Its size against the book's ordinary text. */
  scale: number;
  bold: boolean;
  centred: boolean;
  /** The book's own name for the style: "chapter-title", "h2". */
  name?: string;
}

export function looksLikeHeading({ text, scale, bold, centred, name = "" }: Look): boolean {
  const line = text.replace(/\s+/g, " ").trim();
  if (!/[\p{L}\p{N}]/u.test(line) || line.length > 110) return false;
  const caps = line.length > 3 && line === line.toUpperCase() && /\p{Lu}/u.test(line);
  const named = /chap|head|title|(?:^|[^a-z])h[1-4](?:[^a-z]|$)/i.test(name) && !/subtitle-?page|author/i.test(name);
  const signs = [scale >= 1.18, bold, centred, caps, named].filter(Boolean).length;
  if (saysChapter(line)) return signs >= 1;
  // A line that ends like a sentence, or runs on, is one.
  if (/[.,;:]$/.test(line) && !/^\p{N}+\.$/u.test(line)) return false;
  if (scale >= 1.45) return signs >= 1;
  return signs >= 2 && (scale >= 1.12 || named || (bold && (centred || caps)));
}

// ------------------------------------------------- in a chapter of an EPUB

const BLOCKS = "p, div, h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, figure, section, article, pre, hr";

/** The size most of the text is set in. */
function ordinarySize(sizes: Map<number, number>): number {
  let best = 0;
  let most = 0;
  for (const [size, letters] of sizes) if (letters > most) [best, most] = [size, letters];
  return best;
}

/** A line's own words are bold when the element is, or when one child in bold holds all of them. */
function allBold(element: Element, view: Window): boolean {
  if (Number(view.getComputedStyle(element).fontWeight) >= 600) return true;
  const text = element.textContent?.trim();
  return [...element.children].some((child) => child.textContent?.trim() === text && Number(view.getComputedStyle(child).fontWeight) >= 600);
}

/** How much text has to come before a heading for it to be worth a page of its own. */
const ENOUGH = 700;

/**
 * Marks the headings of a laid-out chapter for the style sheet in
 * `fonts.ts`: `data-heading` keeps one with the text that follows it, and
 * `data-new-page` starts a chapter that shares its file with others on a page
 * of its own.
 */
export function markHeadings(frame: Window) {
  const doc = frame.document;
  const body = doc.body;
  if (!body || body.dataset.headings) return;
  body.dataset.headings = "marked";
  const lines = [...body.querySelectorAll<HTMLElement>("p, div")].filter(
    (each) => !each.querySelector(BLOCKS) && !each.closest("li, td, th, figure, blockquote, aside, h1, h2, h3, h4, h5, h6"),
  );
  const sizes = new Map<number, number>();
  const measured = lines.map((element) => {
    const text = element.textContent ?? "";
    const style = frame.getComputedStyle(element);
    const inner = element.children.length === 1 && element.children[0]!.textContent?.trim() === text.trim() ? element.children[0]! : element;
    const size = parseFloat(frame.getComputedStyle(inner).fontSize) || 16;
    sizes.set(size, (sizes.get(size) ?? 0) + text.length);
    return { element, text, size, centred: style.textAlign === "center" };
  });
  const ordinary = ordinarySize(sizes) || 16;
  for (const { element, text, size, centred } of measured) {
    if (text.length > 160 || !text.trim()) continue;
    const look = { text, scale: size / ordinary, bold: allBold(element, frame), centred, name: element.className };
    if (looksLikeHeading(look)) element.dataset.heading = saysChapter(text) || size / ordinary >= 1.45 ? "1" : "2";
  }

  // Which headings open a chapter: the ones that say so, or else the highest kind used more than once.
  const all = [...body.querySelectorAll<HTMLElement>("h1, h2, h3, [data-heading]")];
  const levelOf = (each: HTMLElement) => (each.dataset.heading ? Number(each.dataset.heading) : Number(each.localName[1]));
  const said = all.filter((each) => saysChapter(each.textContent ?? ""));
  const level = [1, 2].find((wanted) => all.filter((each) => levelOf(each) === wanted).length > 1);
  const openers = new Set(said.length > 1 ? said : all.filter((each) => levelOf(each) === level));
  let since = 0;
  const walker = doc.createTreeWalker(body, 5 /* elements and text */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 3) since += (node as Text).data.trim().length;
    else if (openers.has(node as HTMLElement)) {
      if (since > ENOUGH) (node as HTMLElement).dataset.newPage = "";
      since = 0;
    }
  }
}

/** A heading found in a chapter's file, before it is laid out. */
export interface Found {
  title: string;
  level: number;
  element: Element;
}

/** The headings of a chapter as its file describes them: by their tags, else by lines that look the part. */
export function headingsIn(body: Element): Found[] {
  const clean = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim();
  const tagged = [...body.querySelectorAll("h1, h2, h3")].filter((each) => clean(each));
  if (tagged.length > 0) return tagged.map((element) => ({ title: clean(element).slice(0, 120), level: Number(element.localName[1]) - 1, element }));
  return [...body.querySelectorAll("p, div")]
    .filter((each) => !each.querySelector(BLOCKS) && !each.closest("li, td, blockquote, aside"))
    .flatMap((element) => {
      const text = clean(element);
      if (!text || text.length > 110) return [];
      const style = element.getAttribute("style") ?? "";
      const strong = [...element.querySelectorAll("b, strong")].some((each) => clean(each) === text);
      const look = {
        text,
        scale: element.querySelector("big, font[size]") ? 1.3 : 1,
        bold: strong || /font-weight:\s*(bold|[6-9]00)/.test(style),
        centred: element.getAttribute("align") === "center" || /text-align:\s*center/.test(style) || element.parentElement?.localName === "center",
        name: element.getAttribute("class") ?? "",
      };
      return looksLikeHeading(look) ? [{ title: text, level: saysChapter(text) ? 0 : 1, element }] : [];
    });
}
