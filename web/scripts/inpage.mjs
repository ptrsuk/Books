import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
export const ENTRY = at("../src/reader/inpage.ts");
export const OUTPUT = at("../../app/BooksKit/Sources/BooksUI/Scripts/inpage.js");
const SOURCES = ["inpage.ts", "headings.ts", "pagebreaks.ts", "epub/sentence.ts", "footnote.ts", "wash.ts", "names.ts"];

/** Changes when any file the script is built from does. */
export function fingerprint() {
  const hash = createHash("sha256");
  for (const file of SOURCES) hash.update(readFileSync(at(`../src/reader/${file}`), "utf8").replace(/\r\n/g, "\n"));
  return hash.digest("hex").slice(0, 16);
}
