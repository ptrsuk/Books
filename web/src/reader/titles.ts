// Chapter names in Earmark's own lettering, in a colour from the book's cover.
// Only the names of chapters and parts: the text, and the small headings within
// it, keep the look chosen for the page. In the app the same rules come in with
// inpage.ts.

import { sheetLink } from "./sheet";

export const TITLE_FONT = "Earmark Title";

export interface TitleLook {
  /** The cover's colour as it reads on a light page, and on a dark one. */
  light: string;
  dark: string;
}

const MARK = "data-books-titles";
const OUTSIDE = ":not(table *, aside *, figure *, li *, blockquote *)";
// Written thrice, to outweigh the rules with which the chosen text font is set.
const ROOT = ":root:root:root ";
const BIG = `${ROOT}:is(h1,h2,[data-heading="1"])${OUTSIDE}`;
const SMALL = `${ROOT}:is(h3,[data-heading="2"])${OUTSIDE}`;

const RULES =
  `${BIG},${SMALL}{font-family:"${TITLE_FONT}","Arial Narrow",sans-serif!important;font-weight:800!important;font-style:normal!important;font-variant:normal!important;` +
  "letter-spacing:-.012em!important;word-spacing:.06em!important;text-align:start!important;text-indent:0!important;color:var(--earmark-title)!important;" +
  "hyphens:manual!important;-webkit-hyphens:manual!important;text-wrap:pretty}" +
  // Sized by the text around it, and never so wide that a long word has to be cut.
  `${BIG}{font-size:min(3rem,13vw)!important;line-height:1!important;margin-block-start:.15em!important;margin-block-end:1.1rem!important}` +
  `${SMALL}{font-size:min(1.5rem,8vw)!important;line-height:1.1!important}` +
  // What the book has inside the line says how big it is, not what it looks like.
  `:is(${BIG},${SMALL}) :not(sup,sub,img,svg,svg *){font-family:inherit!important;font-weight:inherit!important;font-style:inherit!important;font-variant:inherit!important;letter-spacing:inherit!important;color:inherit!important}` +
  // Two lines of one name belong together.
  `${BIG}:has(+ :is(h1,h2,h3,[data-heading])){margin-block-end:.4rem!important}`;

/** Whether a colour, as the page says it, is a dark one. */
function isDark(colour: string): boolean {
  const parts = colour.startsWith("#")
    ? [1, 3, 5].map((at) => Number.parseInt(colour.slice(at, at + 2), 16))
    : (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  if (parts.length < 3 || parts.some(Number.isNaN)) return false;
  return (parts[0]! * 299 + parts[1]! * 587 + parts[2]! * 114) / 1000 < 118;
}

const pageColour = (root: HTMLElement) => root.style.getPropertyValue("--USER__backgroundColor").trim();

/** The rules as an element, for a chapter that has not been opened yet. */
export const titleStyle = () => sheetLink(MARK, "", RULES);

/** Sets a chapter's names in the app's lettering, or with null leaves them as the book has them. `page` is the page's colour, when the page may not know it yet. */
export function styleTitles(doc: Document, look: TitleLook | null, page?: string | null): void {
  const root = doc.documentElement;
  const there = doc.head?.querySelector(`[${MARK}]`);
  if (!look) return there?.remove();
  if (!doc.head) return;
  const colour = isDark(page ?? pageColour(root)) ? look.dark : look.light;
  // Only when it changes: whoever watches the page's style would be told again.
  if (root.style.getPropertyValue("--earmark-title") !== colour) root.style.setProperty("--earmark-title", colour);
  if (there) return;
  const style = doc.createElement("style");
  style.setAttribute(MARK, "");
  style.textContent = RULES;
  doc.head.append(style);
}
