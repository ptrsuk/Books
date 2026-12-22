import { screenSpan, offsetRange, textLength, wordsAt, type Flow } from "./epub/sentence";
import { markHeadings } from "./headings";
import { tidyHeadings } from "./pagebreaks";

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
    const box = offsetRange(document, offset, offset + 1)?.getBoundingClientRect();
    if (!box) return false;
    const scroller = document.scrollingElement ?? root;
    if (scrolls()) {
      if (box.top < 0 || box.bottom > innerHeight) scroller.scrollTo({ top: box.top + scrollY - 40, behavior: "instant" });
    } else {
      const left = Math.floor((box.left + scrollX + 1) / innerWidth) * innerWidth;
      if (Math.abs(left - scrollX) > 1) scroller.scrollTo({ left, behavior: "instant" });
    }
    return true;
  },
};
Object.assign(window, { earmark });

tidyHeadings(document);
// The sizes of the text are known only once the book's own style sheets are in.
if (document.readyState === "complete") markHeadings(window);
else addEventListener("load", () => markHeadings(window));
