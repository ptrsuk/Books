// Where the text of a book may be cut into pages.

/**
 * A long word in a big heading is hyphenated where the language allows,
 * instead of being cut wherever the line ends ("Adventur / es").
 */
export function tidyHeadings(doc: Document) {
  if (!doc.head || doc.head.querySelector("style[data-books-headings]")) return;
  const style = doc.createElement("style");
  style.setAttribute("data-books-headings", "");
  style.textContent =
    "h1,h2,h3,h4,h5,h6,hgroup p{-webkit-hyphens:auto;hyphens:auto;hyphenate-limit-chars:6 3 3;-webkit-hyphenate-limit-before:3;-webkit-hyphenate-limit-after:3}" +
    // Where a page may end: not just after a heading, not inside a picture or a
    // short table, and not with one line of a paragraph left on its own.
    "h1,h2,h3,h4,h5,h6,hgroup,[data-heading]{break-after:avoid;break-inside:avoid;-webkit-column-break-after:avoid;-webkit-column-break-inside:avoid}" +
    "p,li,blockquote{orphans:2;widows:2}figure,img,svg,tr{break-inside:avoid;-webkit-column-break-inside:avoid}" +
    // Chapters that share a file each begin on a new page (headings.ts).
    "[data-new-page]{break-before:column;-webkit-column-break-before:always}";
  doc.head.append(style);
}
