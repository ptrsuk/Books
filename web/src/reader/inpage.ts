import { letterBox, offsetRange, screensAway, screenSpan, textLength, wordRange, wordsAt, type Flow } from "./epub/sentence";
import { isNoteMark, noteText } from "./footnote";
import { markHeadings } from "./headings";
import { tidyHeadings } from "./pagebreaks";
import { closeEmptyEnds, cutTallBoxes, fitWide } from "./pagefit";
import { styleTitles, type TitleLook } from "./titles";
import { markNames, nameAt, type NameMark } from "./names";
import { markPassage, type Wash } from "./wash";

// What the iPhone, iPad and Mac app runs inside each chapter of an EPUB, so
// that its pages break, and its places are counted, exactly as here.
// `node scripts/make-inpage.mjs` builds it into the app after a change to it
// or to anything it imports; inpage.test.ts says so when that was forgotten.

const root = document.documentElement;
const style = () => getComputedStyle(root);
const vertical = () => style().writingMode.startsWith("vertical");
const scrolls = () => root.style.getPropertyValue("--USER__view").trim() === "readium-scroll-on";
const flow = (): Flow => (scrolls() ? "down" : style().direction === "rtl" ? "left" : "right");
let total = 0;
/** The link pressed last, which the app asks about before it goes anywhere. */
let pressed: Element | null = null;
addEventListener("click", (event) => { pressed = (event.target as Element | null)?.closest?.("a[href]") ?? null; }, true);

/** When a finger last came down on something that answers to it itself. */
let answered = 0;
addEventListener("pointerdown", (event) => {
  const own = (event.target as Element | null)?.closest?.("a[href], button, input, select, textarea, label, summary, audio, video, [onclick], [role=button]");
  answered = own ? Date.now() : 0;
}, true);

/** The underlined name a finger came down on last, and when. */
let named: { id: number; text: string; when: number } | null = null;
addEventListener("pointerdown", (event) => {
  const found = (event.target as Element | null)?.closest?.("a[href]") ? null : nameAt(document, event.clientX, event.clientY);
  named = found && { ...found, when: Date.now() };
}, true);

const earmark = {
  /** The stretch of the chapter's text on the screen, and its first words, as JSON; empty when there is none. */
  here(): string {
    if (vertical() || !document.body) return "";
    const span = screenSpan(window, flow());
    if (!span) return "";
    total ||= textLength(document.body);
    return JSON.stringify({ ...span, total, words: wordsAt(document, span.from) });
  },
  /** Shows the page with this character of the chapter on it. */
  goTo(offset: number): boolean {
    if (vertical()) return false;
    const box = letterBox(document, offset);
    if (!box) return false;
    const scroller = document.scrollingElement ?? root;
    if (scrolls()) {
      if (box.top < 0 || box.bottom > innerHeight) scroller.scrollTo({ top: box.top + scrollY - 40, behavior: "instant" });
    } else {
      const left = Math.floor(((box.left + box.right) / 2 + scrollX) / innerWidth) * innerWidth;
      if (Math.abs(left - scrollX) > 1) scroller.scrollTo({ left, behavior: "instant" });
    }
    return true;
  },
  /** Washes a passage with colour: the sentence being read out, or what was missed. `to` at or before `from` takes it away. */
  wash(kind: Wash, from: number, to: number): void {
    markPassage(window, kind, to > from ? offsetRange(document, from, to) : null);
  },
  /** Marks the word that starts at a character, which is being said; below 0 for none. */
  word(offset: number): void {
    markPassage(window, "word", offset < 0 ? null : wordRange(document, offset));
  },
  /** How many pages ahead a character is (0: on the screen), and where the chapter now stands, as JSON; empty when it has no such character. */
  away(offset: number): string {
    if (vertical() || !document.body) return "";
    const box = letterBox(document, offset);
    if (!box) return "";
    if (scrolls()) return JSON.stringify({ away: box.top < 0 ? -1 : box.bottom > innerHeight ? 1 : 0, at: Math.round(scrollY) });
    return JSON.stringify({ away: screensAway(box, innerWidth), at: Math.round(scrollX) });
  },
  /** Underlines the names of people the reader has met; none takes the lines away. */
  names(marks: NameMark[]): void {
    markNames(window, marks);
  },
  /** The underlined name that was just tapped, as JSON; empty when there was none. */
  nameTapped(): string {
    const name = named && Date.now() - named.when < 1500 ? JSON.stringify({ id: named.id, text: named.text }) : "";
    named = null;
    return name;
  },
  /** Whether the last tap was on something that answers to it itself. */
  pressedSomething(): boolean {
    return Date.now() - answered < 1500;
  },
  /** Whether the link just pressed is a footnote's mark. */
  onNoteMark(): boolean {
    return pressed !== null && isNoteMark(pressed);
  },
  /** The words of a note, in this chapter or in the file given; empty when it is not one. */
  note(id: string, html?: string): string {
    return noteText(html === undefined ? document : new DOMParser().parseFromString(html, "text/html"), id);
  },
};
Object.assign(window, { earmark });

tidyHeadings(document);
/** Said by the app before the page is loaded: the cover's colours for the names of chapters. */
const titles = (window as { earmarkTitles?: TitleLook }).earmarkTitles;
// The sizes of the text are known only once the book's own style sheets are in.
const settle = () => {
  markHeadings(window);
  if (vertical()) return;
  if (titles) {
    styleTitles(document, titles);
    // The page may turn from light to dark while it is open.
    new MutationObserver(() => styleTitles(document, titles)).observe(root, { attributes: true, attributeFilter: ["style"] });
  }
  closeEmptyEnds(window);
  const fit = () => {
    fitWide(window);
    cutTallBoxes(window);
  };
  fit();
  // Once more when the columns are set and the fonts have arrived, and whenever the page changes size.
  setTimeout(fit, 400);
  addEventListener("resize", fit);
};
if (document.readyState === "complete") settle();
else addEventListener("load", settle);
