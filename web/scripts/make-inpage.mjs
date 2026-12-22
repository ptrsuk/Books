// Builds src/reader/inpage.ts, which the app runs inside the pages of a book.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { rolldown } from "rolldown";
import { ENTRY, OUTPUT, fingerprint } from "./inpage.mjs";

const bundle = await rolldown({ input: ENTRY });
const { output } = await bundle.generate({ format: "iife", minify: false });
mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, `// Made by web/scripts/make-inpage.mjs from web/src/reader/inpage.ts. Do not edit.\n// Sources: ${fingerprint()}\n${output[0].code}`);
console.log(`Wrote ${OUTPUT}`);
