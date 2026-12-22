// Where the text of a book may be cut into pages.

const HEADINGS = "h1,h2,h3,h4,h5,h6,hgroup,[data-heading]";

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
    `${HEADINGS}{break-after:avoid;break-inside:avoid;-webkit-column-break-after:avoid;-webkit-column-break-inside:avoid}` +
    // Safari and Firefox do not heed the first of those between columns, and
    // now and then leave a heading at the foot of a page without its text. So
    // each one holds unseen room below it, which the text is then drawn over:
    // it stays only where a few lines fit too, or where another heading and
    // its first lines do.
    `:is(${HEADINGS})::after{content:"";display:block;block-size:5rem;margin-block-end:-5rem;visibility:hidden}` +
    `:is(${HEADINGS}):has(+ :is(${HEADINGS}))::after{block-size:9rem;margin-block-end:-9rem}` +
    "p,li,blockquote{orphans:2;widows:2}figure,img,svg,tr{break-inside:avoid;-webkit-column-break-inside:avoid}" +
    // Chapters that share a file each begin on a new page (headings.ts).
    "[data-new-page]{break-before:column;-webkit-column-break-before:always}" +
    // Firefox cannot be told to begin a column. An unseen block nearly as tall
    // as the page, which may not be cut, has to move on to the next one, and
    // takes the heading drawn over it along.
    "@supports not ((break-before:column) or (-webkit-column-break-before:always)){" +
    "[data-new-page]{break-inside:auto}" +
    '[data-new-page]::before{content:"";display:block;block-size:80vh;margin-block-end:-80vh;break-inside:avoid;visibility:hidden}}';
  doc.head.append(style);
}
