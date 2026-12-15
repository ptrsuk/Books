import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { zipSync, strToU8 } from "fflate";

export const CHAPTERS = 5;
export const PARAGRAPHS = 60;
export const BOOK_TITLE = "The Long Road";
export const BOOK_AUTHOR = "Edith Example";

/** A sentence that appears once in the book, to look for on the page. */
export function marker(chapter: number, paragraph: number): string {
  return `Milestone ${chapter} point ${paragraph} stands beside the road.`;
}

const FILLER =
  "The road went on over the hill and down to the river, and the walkers went with it, " +
  "talking of small things and looking at the weather as it came in from the west.";

export function chapterHref(chapter: number): string {
  return `OEBPS/text/chapter-${chapter}.xhtml`;
}

function chapterMarkup(chapter: number): string {
  const paragraphs = Array.from({ length: PARAGRAPHS }, (_, i) => {
    return `<p>${marker(chapter, i + 1)} ${FILLER}</p>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter ${chapter}</title></head>
<body>
<h1>Chapter ${chapter}</h1>
${paragraphs}
</body></html>`;
}

/** Write the book the tests read: five chapters of sixty paragraphs. */
export function writeEpub(dest: string): void {
  const numbers = Array.from({ length: CHAPTERS }, (_, i) => i + 1);
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    // The mimetype entry comes first and is stored, as EPUB asks.
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`),
    "OEBPS/content.opf": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${BOOK_TITLE}</dc:title>
    <dc:creator>${BOOK_AUTHOR}</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="id">urn:uuid:6f0d3c1e-2f7a-4f0b-9a55-0e2e5b7f1c01</dc:identifier>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${numbers.map((n) => `    <item id="c${n}" href="text/chapter-${n}.xhtml" media-type="application/xhtml+xml"/>`).join("\n")}
  </manifest>
  <spine>
${numbers.map((n) => `    <itemref idref="c${n}"/>`).join("\n")}
  </spine>
</package>`),
    "OEBPS/nav.xhtml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>
<body><nav epub:type="toc"><ol>
${numbers.map((n) => `<li><a href="text/chapter-${n}.xhtml">Chapter ${n}</a></li>`).join("\n")}
</ol></nav></body></html>`),
  };
  // Positions are counted from the bytes as stored, and this text would
  // squeeze down to almost nothing; stored as it is, a chapter has about
  // fifteen positions, as a chapter of a real book does.
  for (const n of numbers) files[`OEBPS/text/chapter-${n}.xhtml`] = [strToU8(chapterMarkup(n)), { level: 0 }];
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, zipSync(files, { level: 6 }));
}

export const PDF_PAGES = 6;

/** A plain PDF of a few pages, each saying which page it is. */
export function writePdf(dest: string): void {
  const objects: string[] = [];
  const kids = Array.from({ length: PDF_PAGES }, (_, i) => `${4 + i * 2} 0 R`).join(" ");
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${PDF_PAGES} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  for (let i = 0; i < PDF_PAGES; i++) {
    const text = `BT /F1 28 Tf 72 700 Td (Six Pages, page ${i + 1}) Tj ET`;
    objects[4 + i * 2] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`;
    objects[5 + i * 2] = `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  }
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let n = 1; n < objects.length; n++) {
    offsets[n] = out.length;
    out += `${n} 0 obj\n${objects[n]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objects.length; n++) out += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info << /Title (Six Pages) /Author (Pat Paper) >> >>\n`;
  out += `startxref\n${xref}\n%%EOF\n`;
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, out, "latin1");
}

/** Lay out the library folder: the book, a PDF and an audiobook. */
export function writeLibrary(root: string, fixtures: string): void {
  writeEpub(join(root, BOOK_AUTHOR, BOOK_TITLE, "The Long Road.epub"));
  writePdf(join(root, "Pat Paper", "Six Pages", "Six Pages.pdf"));
  const audio = join(root, "Audio Author", "The Test Audiobook");
  mkdirSync(audio, { recursive: true });
  copyFileSync(join(fixtures, "audiobook.m4b"), join(audio, "book.m4b"));
}

/**
 * The name KOReader gives a file: the MD5 of 1024-byte samples at offsets
 * 0, 1 KiB, 4 KiB, 16 KiB and so on, as far as the file reaches.
 */
export function koreaderDigest(bytes: Uint8Array): string {
  const hash = createHash("md5");
  const offsets = [0, ...Array.from({ length: 11 }, (_, i) => 1024 * 4 ** i)];
  for (const offset of offsets) {
    if (offset >= bytes.length) break;
    hash.update(bytes.subarray(offset, offset + 1024));
  }
  return hash.digest("hex");
}

export function md5(text: string): string {
  return createHash("md5").update(text).digest("hex");
}

export { readFileSync };
