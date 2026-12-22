// Reading fonts that ship with the app, so these choices look the same on
// every device and work with no connection. All three are under the SIL Open
// Font License 1.1 (see THIRD-PARTY-FONTS.md).

import literata from "@fontsource-variable/literata/files/literata-latin-wght-normal.woff2?url";
import literataItalic from "@fontsource-variable/literata/files/literata-latin-wght-italic.woff2?url";
import literataExt from "@fontsource-variable/literata/files/literata-latin-ext-wght-normal.woff2?url";
import literataExtItalic from "@fontsource-variable/literata/files/literata-latin-ext-wght-italic.woff2?url";
import atkinson from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2?url";
import atkinsonItalic from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-italic.woff2?url";
import atkinsonBold from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2?url";
import atkinsonBoldItalic from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-italic.woff2?url";
import atkinsonExt from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-ext-400-normal.woff2?url";
import atkinsonExtItalic from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-ext-400-italic.woff2?url";
import atkinsonExtBold from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-ext-700-normal.woff2?url";
import atkinsonExtBoldItalic from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-ext-700-italic.woff2?url";
import dyslexic from "@fontsource/opendyslexic/files/opendyslexic-latin-400-normal.woff2?url";
import dyslexicItalic from "@fontsource/opendyslexic/files/opendyslexic-latin-400-italic.woff2?url";
import dyslexicBold from "@fontsource/opendyslexic/files/opendyslexic-latin-700-normal.woff2?url";
import dyslexicBoldItalic from "@fontsource/opendyslexic/files/opendyslexic-latin-700-italic.woff2?url";

const LATIN =
  "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT =
  "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

interface Face {
  family: string;
  file: string;
  weight: string;
  italic?: boolean;
  range: string;
}

const FACES: Face[] = [
  { family: "Literata", file: literata, weight: "200 900", range: LATIN },
  { family: "Literata", file: literataItalic, weight: "200 900", italic: true, range: LATIN },
  { family: "Literata", file: literataExt, weight: "200 900", range: LATIN_EXT },
  { family: "Literata", file: literataExtItalic, weight: "200 900", italic: true, range: LATIN_EXT },
  { family: "Atkinson Hyperlegible", file: atkinson, weight: "400", range: LATIN },
  { family: "Atkinson Hyperlegible", file: atkinsonItalic, weight: "400", italic: true, range: LATIN },
  { family: "Atkinson Hyperlegible", file: atkinsonBold, weight: "700", range: LATIN },
  { family: "Atkinson Hyperlegible", file: atkinsonBoldItalic, weight: "700", italic: true, range: LATIN },
  { family: "Atkinson Hyperlegible", file: atkinsonExt, weight: "400", range: LATIN_EXT },
  { family: "Atkinson Hyperlegible", file: atkinsonExtItalic, weight: "400", italic: true, range: LATIN_EXT },
  { family: "Atkinson Hyperlegible", file: atkinsonExtBold, weight: "700", range: LATIN_EXT },
  { family: "Atkinson Hyperlegible", file: atkinsonExtBoldItalic, weight: "700", italic: true, range: LATIN_EXT },
  { family: "OpenDyslexic", file: dyslexic, weight: "400", range: LATIN },
  { family: "OpenDyslexic", file: dyslexicItalic, weight: "400", italic: true, range: LATIN },
  { family: "OpenDyslexic", file: dyslexicBold, weight: "700", range: LATIN },
  { family: "OpenDyslexic", file: dyslexicBoldItalic, weight: "700", italic: true, range: LATIN },
];

function rule(face: Face, address: string): string {
  return (
    `@font-face{font-family:"${face.family}";font-style:${face.italic ? "italic" : "normal"};` +
    `font-weight:${face.weight};font-display:swap;` +
    `src:url("${address}") format("woff2");unicode-range:${face.range}}`
  );
}

const MARK = "data-books-fonts";

/**
 * Makes the bundled fonts available to the app's own page. A font file is
 * only fetched once something on the page uses it.
 */
export function installFonts() {
  if (document.head.querySelector(`style[${MARK}]`)) return;
  const style = document.createElement("style");
  style.setAttribute(MARK, "");
  style.textContent = FACES.map((face) => rule(face, new URL(face.file, document.baseURI).href)).join("\n");
  document.head.append(style);
}

/** The bundled family a font stack starts with, if it does. */
export function bundledFamily(stack: string | null | undefined): string | null {
  const first = stack?.split(",")[0]?.trim().replace(/^["']|["']$/g, "");
  return FACES.some((face) => face.family === first) ? first! : null;
}

const blobs = new Map<string, Promise<string>>();

/** A font file as a blob address, fetched once and kept for the visit. */
function blobFor(file: string): Promise<string> {
  let made = blobs.get(file);
  if (!made) {
    made = fetch(new URL(file, document.baseURI))
      .then((response) => {
        if (!response.ok) throw new Error(`font ${response.status}`);
        return response.blob();
      })
      .then((blob) => URL.createObjectURL(blob));
    // A failed fetch may work next time, as when coming back online.
    made.catch(() => blobs.delete(file));
    blobs.set(file, made);
  }
  return made;
}

/**
 * Makes one bundled family available inside a book's page. Those pages only
 * allow fonts from blob and data addresses, so the files are fetched here
 * and handed over as blobs. Does nothing for a stack of system fonts.
 */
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

export async function installFontsInFrame(doc: Document, stack: string | null | undefined): Promise<void> {
  const family = bundledFamily(stack);
  if (!family || !doc.head || doc.head.querySelector(`style[${MARK}="${family}"]`)) return;
  const faces = FACES.filter((face) => face.family === family);
  try {
    const addresses = await Promise.all(faces.map((face) => blobFor(face.file)));
    if (!doc.head || doc.head.querySelector(`style[${MARK}="${family}"]`)) return;
    const style = doc.createElement("style");
    style.setAttribute(MARK, family);
    style.textContent = faces.map((face, index) => rule(face, addresses[index]!)).join("\n");
    doc.head.append(style);
  } catch (error) {
    // The stack's next font is used instead.
    console.warn("A reading font could not be loaded:", error);
  }
}
